// Stage what the packaged app carries so "On this computer" can run a Patch server
// and a host with nothing installed and nothing downloaded (spec/05 § Desktop first
// run): the server release, and the host build for the platform being packaged
// (darwin-arm64 for the Mac app, linux-x64 for the AppImage), and the pinned Node
// that runs that server, since the app's own binary cannot be used as one (the
// RunAsNode fuse is off, scripts/electron-policy.cjs). electron-builder copies
// build/staged/{server,host,node} into the app's resources.
//
// NO FALLBACK: an app packaged without either would ship a first-run choice that
// cannot be honoured, so a missing host build or a failed server build stops
// the packaging here, with what to run.
//
//   node scripts/stage-resources.cjs [--target=linux-x64]   (default: this machine)
//
// Exported for the test: stage({ repoRoot, desktopDir, nodeDir, buildServer, target }).

const {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
} = require('node:fs');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

/** The host target the app is packaged for, as the host builds name it (`darwin-arm64`). */
function targetFor(platform = process.platform, arch = process.arch) {
  return `${platform}-${arch}`;
}

/** The host files the app needs: the manifest, the installer, and the build for `target`. */
const wanted = (name, target = 'darwin-arm64') =>
  !/\.tar\.gz(\.sig)?$/.test(name) || name.includes(`-${target}.`);

/**
 * sharp ships one libvips and one binding per platform (`@img/sharp-darwin-x64`,
 * `@img/sharp-libvips-linuxmusl-arm64`, …) and the release is built with all of
 * them so it can run anywhere. The app runs on one, so the others are ~90 MB of
 * dead weight. Anything that is not an os-arch build (the wasm fallback) stays.
 */
const SHARP_PLATFORM =
  /^(?:@img\+)?sharp-(?:libvips-)?((?:darwin|linux|linuxmusl|win32)-[a-z0-9]+)$/;

/**
 * Remove the sharp builds for platforms other than `target` from the server's modules
 * (`<release>/server`); returns how many. None at all means they have moved, and the app
 * would carry every one of them.
 */
function pruneNativeModules(serverDir, target) {
  const pnpmDir = path.join(serverDir, 'node_modules', '.pnpm');
  // Packages live as .pnpm/@img+sharp-*@ver and are linked from every @img
  // directory beside them; both the package and its links go.
  const scopes = [pnpmDir, path.join(serverDir, 'node_modules', '@img')];
  const hoisted = path.join(pnpmDir, 'node_modules', '@img');
  scopes.push(hoisted);
  for (const entry of readdirSync(pnpmDir)) {
    const inner = path.join(pnpmDir, entry, 'node_modules', '@img');
    if (lstatExists(inner)) scopes.push(inner);
  }
  let removed = 0;
  for (const scope of scopes) {
    if (!lstatExists(scope)) continue;
    for (const name of readdirSync(scope)) {
      const m = SHARP_PLATFORM.exec(name.replace(/@[^@+]+$/, ''));
      if (!m || m[1] === target) continue;
      rmSync(path.join(scope, name), { recursive: true, force: true });
      removed++;
    }
  }
  if (removed === 0) throw new Error(`no other platform's sharp to leave out under ${pnpmDir}`);
  return removed;
}

function lstatExists(p) {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

function stage({ repoRoot, desktopDir, nodeDir, buildServer, target = targetFor() }) {
  const staged = path.join(desktopDir, 'build', 'staged');
  rmSync(staged, { recursive: true, force: true });
  mkdirSync(staged, { recursive: true });

  const hostOut = path.join(repoRoot, 'dist', 'host');
  if (!existsSync(path.join(hostOut, 'host-latest.json'))) {
    throw new Error(
      `No host build at ${hostOut}. Run \`pnpm build:host\` first: the app carries the host it sets up on this computer.`,
    );
  }
  mkdirSync(path.join(staged, 'host'));
  let carried = 0;
  for (const name of readdirSync(hostOut)) {
    if (!wanted(name, target)) continue;
    // The host build also leaves the folder the tarball was made from beside it.
    // Nothing reads it, and it is three times the size of the tarball.
    if (!statSync(path.join(hostOut, name)).isFile()) continue;
    cpSync(path.join(hostOut, name), path.join(staged, 'host', name), { recursive: true });
    if (name.endsWith(`-${target}.tar.gz`)) carried++;
  }
  // The local server hands this to `curl …/api/daemon/install.sh | sh`; without
  // it the host install answers 404 and the first run cannot finish.
  if (!existsSync(path.join(staged, 'host', 'install-host.sh'))) {
    throw new Error(
      `${hostOut} has no install-host.sh (the host installer build-host.mjs puts there).`,
    );
  }
  if (carried === 0) {
    throw new Error(
      `${hostOut} has no ${target} host build; the app would have no host to install.`,
    );
  }

  // Just the binary and its licence: no npm, no headers.
  mkdirSync(path.join(staged, 'node', 'bin'), { recursive: true });
  cpSync(path.join(nodeDir, 'bin', 'node'), path.join(staged, 'node', 'bin', 'node'));
  cpSync(path.join(nodeDir, 'LICENSE'), path.join(staged, 'node', 'LICENSE'));

  const release = buildServer(path.join(staged, 'server-build'));
  cpSync(release, path.join(staged, 'server'), { recursive: true, verbatimSymlinks: true });
  pruneNativeModules(path.join(staged, 'server', 'server'), target);
  rmSync(path.join(staged, 'server-build'), { recursive: true, force: true });
  return staged;
}

function buildServerRelease(out) {
  const repoRoot = path.resolve(__dirname, '..', '..', '..');
  execFileSync(
    'node',
    [path.join(repoRoot, 'scripts', 'build-server.mjs'), `--out=${out}`, '--no-tarball'],
    {
      cwd: repoRoot,
      stdio: 'inherit',
    },
  );
  const dirs = readdirSync(out).filter((n) => n.startsWith('patch-server-'));
  if (dirs.length !== 1)
    throw new Error(`expected one patch-server-* release in ${out}, found ${dirs.length}`);
  return path.join(out, dirs[0]);
}

module.exports = { stage, wanted, pruneNativeModules, targetFor };

async function main() {
  const desktopDir = path.resolve(__dirname, '..');
  const repoRoot = path.resolve(desktopDir, '..', '..');
  const flag = process.argv.find((a) => a.startsWith('--target='));
  const target = flag ? flag.slice('--target='.length) : targetFor();
  const script = (name) => import(pathToFileURL(path.join(repoRoot, 'scripts', name)).href);
  const { fetchNode } = await script('fetch-vendor.mjs');
  const { NODE_PIN } = await script('lib/shipped-node.mjs');
  const vendor = path.join(desktopDir, 'build', 'vendor');
  await fetchNode(vendor, target);
  const nodeDir = path.join(vendor, 'node', `node-v${NODE_PIN}-${target}`);
  const staged = stage({ repoRoot, desktopDir, nodeDir, buildServer: buildServerRelease, target });
  // What the carried screens are, for the app to check each against as it loads it
  // (web-bundle/store.ts). In dist/, so inside the archive whose hash the app is signed
  // with; the screens themselves are outside it.
  const { writeWebBundle } = await script('build-server.mjs');
  await writeWebBundle({ dir: path.join(staged, 'server'), out: path.join(desktopDir, 'dist') });
  console.log(`[stage] ${target}: staged into ${staged}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`[stage] ${err.message}`);
    process.exit(1);
  });
}
