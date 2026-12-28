#!/usr/bin/env node
// `pnpm build:server` — the Patch server as an installable release.
//
// One directory (and, from the CLI, a tarball of it) holding the server, the SPA
// it serves, and the installer:
//
//   patch-server-<release>/
//     patch-server        launcher (packages/server/release/patch-server)
//     install             installer (packages/server/release/install)
//     server.env.example  config template
//     server/             @patch/server's dist + production node_modules,
//                         with @patch/wire and @patch/auth copied in
//     web/                the SPA (packages/web/dist)
//     build-info.json     { release, version, gitSha, builtAt, serverSha, web }
//
// Beside the tarball it writes `web-bundle.json`, the release file the desktop app
// installs its screens from: `{ version, files: [{ path, bytes, sha256 }] }`.
//
// Pure JavaScript — no native addons — so one release runs on any OS/arch with
// Node 22.13+. Install it with `<release>/install`; that is how the live box is
// installed by every server from its release (src/self-update.ts), so self-hosting and production are one path.
//
// `--reuse-server=<release dir>` assembles a release around an EXISTING server
// build — its `server/` and its server identity — with a freshly built SPA, so
// a UI change does not ship a new server version.
//
// NO FALLBACK: a missing entry bundle, a failed build or a reused release that
// is not stamped aborts.
//
// Usage:
//   node scripts/build-server.mjs [--out=dist/server] [--reuse-server=DIR] [--no-tarball]

import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMain } from './lib/is-main.mjs';

const sh = (cmd, args, opts) => execFileSync(cmd, args, { stdio: 'inherit', ...opts });

/**
 * Build a release under `out` from the workspace at `root`, stamped with `info`
 * (scripts/version.mjs buildInfo()). Returns `{ dir, release, bundle }`, where
 * `bundle` is the SPA entry script the release serves.
 */
export function buildServerRelease({ root, info, out, reuseServer = null, log = console.log }) {
  const release = info.version;
  const dir = join(out, `patch-server-${release}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });

  // The SPA and the server resolve their workspace packages through each one's
  // dist, which a fresh checkout does not have. Build every package either of
  // them depends on, taken from their package.json files, so a new one is never
  // left out (a hand-kept list missed @patch/editor and failed every release).
  log('release → building the packages the SPA and the server depend on');
  sh('pnpm', ['--filter-prod', '@patch/web^...', '--filter-prod', '@patch/server^...', 'build'], {
    cwd: root,
  });
  // Every surface's direct call runs Smart Turn and Silero VAD on the device, from
  // the copies the SPA serves (spec/07 § Direct calls). Pinned and checksummed; present is kept.
  log('release → fetching the Smart Turn and Silero VAD models for the SPA');
  sh('node', ['scripts/fetch-vendor.mjs', '--web-models', '--out=packages/web/public'], {
    cwd: root,
  });
  log(`release → building SPA ${info.version} / ${info.gitSha}`);
  sh('pnpm', ['--filter', '@patch/web', 'build'], {
    cwd: root,
    env: {
      ...process.env,
      PATCH_VERSION: info.version,
      PATCH_GIT_SHA: info.gitSha,
      PATCH_BUILT_AT: info.builtAt,
    },
  });
  const webDist = join(root, 'packages/web/dist');
  const bundle = readFileSync(join(webDist, 'index.html'), 'utf8').match(
    /assets\/index-[A-Za-z0-9_-]+\.js/,
  )?.[0];
  if (!bundle) throw new Error(`no entry bundle in ${webDist}/index.html`);
  // Every surface's direct call runs Smart Turn and Silero VAD on the device, from
  // these copies (spec/07 § Direct calls). A release without them would fail every direct call.
  for (const model of ['smart_turn.onnx', 'silero_vad.onnx']) {
    if (!existsSync(join(webDist, 'models', model))) {
      throw new Error(
        `the SPA has no models/${model} — run \`node scripts/fetch-vendor.mjs --web-models --out=packages/web/public\` before building`,
      );
    }
  }
  cpSync(webDist, join(dir, 'web'), { recursive: true });

  let server;
  if (reuseServer) {
    const prev = JSON.parse(readFileSync(join(reuseServer, 'build-info.json'), 'utf8'));
    for (const k of ['version', 'gitSha', 'builtAt', 'serverSha']) {
      if (typeof prev[k] !== 'string' || !prev[k]) {
        throw new Error(`${reuseServer}/build-info.json has no ${k} — cannot reuse its server`);
      }
    }
    if (!existsSync(join(reuseServer, 'server/dist/index.js'))) {
      throw new Error(`${reuseServer} has no server/dist/index.js — cannot reuse its server`);
    }
    log(`release → reusing server ${prev.version} / ${prev.gitSha} from ${reuseServer}`);
    cpSync(join(reuseServer, 'server'), join(dir, 'server'), {
      recursive: true,
      verbatimSymlinks: true,
    });
    server = {
      version: prev.version,
      gitSha: prev.gitSha,
      builtAt: prev.builtAt,
      serverSha: prev.serverSha,
    };
  } else {
    log(`release → building server ${info.version} / ${info.gitSha}`);
    sh('pnpm', ['--filter', '@patch/server', 'build'], { cwd: root });
    // Its own production node_modules, with the workspace libs COPIED in (not
    // linked back to the tree), so the release runs with the source tree gone.
    sh('pnpm', ['--filter', '@patch/server', 'deploy', '--prod', '--legacy', join(dir, 'server')], {
      cwd: root,
    });
    // pnpm hoists a link to the package itself pointing back into the tree it
    // was deployed from. Nothing imports @patch/server by name.
    rmSync(join(dir, 'server/node_modules/.pnpm/node_modules/@patch/server'), { force: true });
    // deploy copies the package folder, not just what runs: the Dockerfile, the
    // tests, a coverage report and probe scripts have no business in a release.
    for (const f of [
      'Dockerfile',
      'fcm-probe.mjs',
      'fcm-probe.mjs.bak',
      'stryker.config.json',
      'vitest.config.ts',
      'test',
      'coverage',
      'artifacts',
    ]) {
      rmSync(join(dir, 'server', f), { recursive: true, force: true });
    }
    // The pairing-code exchange is WebAssembly: load it from what was just
    // deployed, so a release that cannot fails here and not on someone's box.
    sh(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "await (await import('@patch/auth/typed-code')).loadTypedCode()",
      ],
      { cwd: join(dir, 'server') },
    );
    server = {
      version: info.version,
      gitSha: info.gitSha,
      builtAt: info.builtAt,
      serverSha: info.serverSha,
    };
  }

  const tmpl = join(root, 'packages/server/release');
  for (const f of RELEASE_TEMPLATE) {
    cpSync(join(tmpl, f), join(dir, f));
  }
  chmodSync(join(dir, 'patch-server'), 0o755);
  chmodSync(join(dir, 'install'), 0o755);
  writeFileSync(
    join(dir, 'build-info.json'),
    `${JSON.stringify({ release, ...server, web: { gitSha: info.gitSha, bundle } }, null, 2)}\n`,
  );
  log(`release → ${dir}`);
  return { dir, release, bundle };
}

/** What a release takes from packages/server/release as it is. */
export const RELEASE_TEMPLATE = [
  'patch-server',
  'install',
  'install-server.sh',
  'server.env.example',
];

/**
 * What the one-command installer downloads (packages/server/release/install-server.sh):
 * the release tarball under a name that never changes, its checksum beside it,
 * and the installer itself. Publish these three together at one URL.
 */
export function writeInstallChannel({ root, out, tarball }) {
  const sum = createHash('sha256').update(readFileSync(tarball)).digest('hex');
  const stable = join(out, 'patch-server.tar.gz');
  cpSync(tarball, stable);
  writeFileSync(`${stable}.sha256`, `${sum}  patch-server.tar.gz\n`);
  cpSync(join(root, 'packages/server/release/install-server.sh'), join(out, 'install.sh'));
  chmodSync(join(out, 'install.sh'), 0o755);
  return { stable, sum, installer: join(out, 'install.sh') };
}

/**
 * `web-bundle.json` for the release in `dir`, written to `out`. The listing is made by
 * the release's own server, the code that will serve those files, so the two cannot disagree.
 */
export async function writeWebBundle({ dir, out }) {
  const { describeReleaseWebBundle, RELEASE_WEB_BUNDLE } = await import(
    pathToFileURL(join(dir, 'server/dist/web-bundle.js')).href
  );
  if (!describeReleaseWebBundle) {
    throw new Error(`the server in ${dir} cannot describe its web bundle: build it from this tree`);
  }
  const file = join(out, RELEASE_WEB_BUNDLE);
  writeFileSync(file, `${JSON.stringify(await describeReleaseWebBundle(join(dir, 'web')))}\n`);
  return file;
}

if (isMain(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const args = process.argv.slice(2);
  const val = (n) => args.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const { buildInfo } = await import('./version.mjs');
  const out = resolve(val('out') ?? join(root, 'dist/server'));
  const { dir, release } = buildServerRelease({
    root,
    info: buildInfo(),
    out,
    reuseServer: val('reuse-server') ? resolve(val('reuse-server')) : null,
  });
  if (!args.includes('--no-tarball')) {
    const tarball = join(out, `patch-server-${release}.tar.gz`);
    sh('tar', ['-czf', tarball, '-C', out, `patch-server-${release}`]);
    console.log(`release → ${tarball}`);
    const { stable, installer } = writeInstallChannel({ root, out, tarball });
    console.log(`install channel → ${stable} (+ .sha256) and ${installer}`);
    console.log(`web bundle → ${await writeWebBundle({ dir, out })}`);
  }
  console.log(`\nInstall it with:  ${dir}/install`);
}
