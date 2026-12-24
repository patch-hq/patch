#!/usr/bin/env node
// `pnpm build:host` — the host's installable artifact, one per OS/arch.
//
// spec/11 § Host installation + spec/18 § Two shipping shapes. Each artifact
// is a directory (and a tarball of it) holding exactly:
//
//   node               the pinned Node runtime for that OS/arch
//   host.mjs         the host and its pure-JS dependencies, one esbuild bundle
//   bin/               the stdio MCP server every SDK query launches
//   skill/patch-cli/   the CLI skill the install writes into the user's skills dir
//   install            the installer (sh entry + its bundled program)
//   install.mjs
//   build-info.json    version, source commit, build instant, target
//
// Voice is NOT in it. onnxruntime-node, sherpa-onnx, silero_vad.onnx and
// smart_turn.onnx (~120 MB) are built into a second, separately signed tarball,
// patch-voice-<version>-<target>.tar.gz, that the host fetches on first use as
// its optional `voice` component (components.ts). The manifest's artifact entry
// names it under `voice`, with its own sha256 and signature.
//
// Targets: darwin-arm64, linux-x64, linux-arm64. macOS x64 is NOT a target —
// onnxruntime-node ships no darwin-x64 binary and every artifact carries VAD,
// so the target cannot be built (spec/11 § Host installation).
//
// What is deliberately NOT in here: the agent backend (provisioned on the
// host), the Python environment the voice sidecars need, and the large model
// weights (Kokoro ~340 MB, local Whisper ~1.5 GB) — those are optional
// components the host downloads per host.
//
// NO FALLBACK anywhere: a missing vendored input, a missing signing key or a
// failed signature aborts the build. An unsigned or half-built artifact would
// be indistinguishable from a good one at install time.

import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  closeSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ed from '@noble/ed25519';
import { sha512 } from '@noble/hashes/sha512';
import { buildInfo } from './version.mjs';
import { isMain } from './lib/is-main.mjs';

ed.etc.sha512Sync = (...m) => sha512(ed.etc.concatBytes(...m));

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DAEMON = join(REPO_ROOT, 'packages', 'host');

/**
 * macOS: the runtime ships as a signed `Patch Host.app`, sealed whole. TCC
 * stores Allow against the bundle id and checks it against the bundle's
 * signature, so the Info.plist has to be inside that signature: an Info.plist
 * dropped next to a separately signed binary leaves a bundle that fails
 * `codesign --verify`, and every Allow is saved and then never matches.
 * The plist carries no version, so the bundle only changes when node does.
 */
const HOST_APP_NAME = 'Patch Host.app';
const HOST_APP_ICON = 'patch-host';

function hostAppInfoPlist() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>${HOST_APP_BUNDLE_ID}</string>
  <key>CFBundleName</key>
  <string>Patch</string>
  <key>CFBundleDisplayName</key>
  <string>Patch</string>
  <key>CFBundleIconFile</key>
  <string>${HOST_APP_ICON}</string>
  <key>CFBundleExecutable</key>
  <string>patch-host</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
`;
}

/**
 * Screen control's macOS helper (spec/02 § Screen control), compiled from
 * packages/host/native/patch-screen. It sits beside patch-host inside the app, so
 * the app's own Accessibility and Screen Recording grants cover it, and it is
 * signed first so the app's seal includes it (which also means a changed helper
 * changes patch-host's code hash, and the installer replaces the app).
 */
export function buildScreenHelper(outFile) {
  const source = join(DAEMON, 'native', 'patch-screen');
  mkdirSync(dirname(outFile), { recursive: true });
  sh('swiftc', [
    '-O',
    '-target',
    'arm64-apple-macos14.0',
    '-o',
    outFile,
    ...readdirSync(source)
      .filter((f) => f.endsWith('.swift'))
      .sort()
      .map((f) => join(source, f)),
  ]);
}

function signHostApp(outDir, identity) {
  const app = join(outDir, HOST_APP_NAME);
  const exe = join(app, 'Contents', 'MacOS', 'patch-host');
  const helper = join(app, 'Contents', 'MacOS', 'patch-screen');
  rmSync(app, { recursive: true, force: true });
  mkdirSync(dirname(exe), { recursive: true });
  writeFileSync(join(app, 'Contents', 'Info.plist'), hostAppInfoPlist());
  mkdirSync(join(app, 'Contents', 'Resources'), { recursive: true });
  copyFileSync(
    join(DAEMON, 'installer', `${HOST_APP_ICON}.icns`),
    join(app, 'Contents', 'Resources', `${HOST_APP_ICON}.icns`),
  );
  copyFileSync(join(outDir, 'node'), exe);
  chmodSync(exe, 0o755);
  buildScreenHelper(helper);
  sh('codesign', [
    '--force',
    timestampFlag(identity),
    '--identifier',
    `${HOST_APP_BUNDLE_ID}.screen`,
    '--options',
    'runtime',
    '--sign',
    identity,
    helper,
  ]);
  sh('codesign', [
    '--force',
    timestampFlag(identity),
    '--identifier',
    HOST_APP_BUNDLE_ID,
    '--options',
    'runtime',
    '--entitlements',
    process.env.PATCH_CODESIGN_ENTITLEMENTS ?? join(DAEMON, 'installer', 'host-entitlements.plist'),
    '--sign',
    identity,
    app,
  ]);
  sh('codesign', ['--verify', '--strict', '--deep', '--verbose=2', app]);
  // No top-level `node` on macOS. The installer runs the bundle's executable
  // (installer/install), and a `node` hard-linked to it carries a signature that
  // seals an Info.plist it is not beside: macOS kills it on launch, and
  // notarisation refuses the whole Mac app that carries this artifact for it.
  rmSync(join(outDir, 'node'));
}

/**
 * A Developer ID signature is timestamped by Apple, as notarisation requires;
 * any other identity (self-signed, or `-` ad hoc) is not, since Apple's
 * timestamp server is only for Apple-issued certificates' signatures.
 */
export function timestampFlag(identity) {
  return /^Developer ID Application: /.test(identity) ? '--timestamp' : '--timestamp=none';
}

const MACHO_MAGIC = new Set([
  0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca,
]);

/** True for a Mach-O executable, library or bundle (thin or universal). */
export function isMachO(file) {
  const fd = openSync(file, 'r');
  try {
    const b = Buffer.alloc(4);
    if (readSync(fd, b, 0, 4, 0) < 4) return false;
    return MACHO_MAGIC.has(b.readUInt32BE(0));
  } finally {
    closeSync(fd);
  }
}

/**
 * Every Mach-O file in the artifact, symlinks skipped. Found by content, not by
 * a list: notarisation unpacks the tarball the Mac app carries and refuses ANY
 * binary that is unsigned or lacks a secure timestamp, and a list fell behind
 * when sherpa-onnx's libraries were added.
 */
export function machOFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) out.push(...machOFiles(p));
    else if (st.isFile() && st.size >= 4 && isMachO(p)) out.push(p);
  }
  return out;
}

/** The three shipping targets. */
export const TARGETS = [
  { target: 'darwin-arm64', platform: 'darwin', arch: 'arm64', node: 'darwin-arm64' },
  { target: 'linux-x64', platform: 'linux', arch: 'x64', node: 'linux-x64' },
  { target: 'linux-arm64', platform: 'linux', arch: 'arm64', node: 'linux-arm64' },
];

/** Signing identifier of the macOS runtime = bundle id of the installed host app (installer/main.ts). */
const HOST_APP_BUNDLE_ID = (() => {
  const src = readFileSync(join(DAEMON, 'src', 'installer', 'service', 'ops.ts'), 'utf8');
  const m = /export const SERVICE_LABEL = '([^']+)'/.exec(src);
  if (!m) die('SERVICE_LABEL not found in packages/host/src/installer/service/ops.ts');
  return m[1];
})();

const NODE_VERSION = readFileSync(join(REPO_ROOT, '.nvmrc'), 'utf8').trim();

function die(msg) {
  process.stderr.write(`build:host: ${msg}\n`);
  process.exit(1);
}

function requireDir(path, what) {
  if (!existsSync(path)) die(`${what} not found at ${path}`);
  return path;
}

/**
 * The vendored build inputs: the pinned Node runtimes, the per-platform
 * onnxruntime-node prebuilds, silero_vad.onnx and smart_turn.onnx. Kept outside the repo (they
 * are ~500 MB of third-party binaries) and named explicitly, so a build either
 * has every input it needs or fails saying which one is missing.
 */
function vendorRoot() {
  const dir = process.env.PATCH_BUILD_VENDOR;
  if (!dir) {
    die(
      'PATCH_BUILD_VENDOR is not set. It must point at a directory holding:\n' +
        `  node/node-v<version>-<target>/bin/node   (pinned Node, .nvmrc says ${NODE_VERSION})\n` +
        '  onnxruntime-node/{package.json,dist/,<platform>-<arch>/}\n' +
        '  models/silero_vad.onnx\n' +
        '  models/smart_turn.onnx\n' +
        '  ripgrep/<target>/{package.json,bin/rg}',
    );
  }
  return requireDir(resolve(dir), 'PATCH_BUILD_VENDOR');
}

function nodeBinaryFor(vendor, t) {
  const candidates = [
    join(vendor, 'node', `node-v${NODE_VERSION}-${t.node}`, 'bin', 'node'),
    join(vendor, 'node', `node-v${NODE_VERSION}.0-${t.node}`, 'bin', 'node'),
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  // The pin in .nvmrc may be a major line; accept the one vendored build of it.
  const dir = join(vendor, 'node');
  const match = existsSync(dir)
    ? execFileSync('ls', [dir], { encoding: 'utf8' })
        .split('\n')
        .filter((n) => n.startsWith(`node-v${NODE_VERSION}`) && n.endsWith(`-${t.node}`))
    : [];
  if (match.length === 1) {
    const p = join(dir, match[0], 'bin', 'node');
    if (existsSync(p)) return p;
  }
  die(
    `no pinned Node runtime for ${t.target}: looked for ${candidates.join(', ')}. ` +
      'Vendor the matching nodejs.org tarball.',
  );
}

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/**
 * The project's artifact signing identity: an Ed25519 key held by whoever
 * publishes builds. The signature over each artifact is what the self-update
 * path verifies against (spec/11 § Host installation), and the public half
 * goes into the manifest the server serves.
 */
function signingKey() {
  const path = process.env.PATCH_ARTIFACT_SIGNING_KEY;
  if (!path) {
    die(
      'PATCH_ARTIFACT_SIGNING_KEY is not set. It must point at the project signing key ' +
        '(a base64url Ed25519 32-byte seed). Every artifact is signed; an unsigned one ' +
        'could not be verified by the self-update path.',
    );
  }
  if (!existsSync(path)) die(`signing key not found at ${path}`);
  const seed = Buffer.from(readFileSync(path, 'utf8').trim(), 'base64url');
  if (seed.length !== 32)
    die(`signing key at ${path} is ${seed.length} bytes, expected a 32-byte seed`);
  return {
    seed: new Uint8Array(seed),
    publicKey: Buffer.from(ed.getPublicKey(seed)).toString('base64url'),
  };
}

export async function esbuild() {
  const mod = await import('esbuild');
  return mod.default ?? mod;
}

export async function bundle(esb, entry, outfile) {
  await esb.build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    // Everything pure-JS goes IN. The two exceptions cannot be flattened into a
    // single file, so they ship BESIDE the bundle instead:
    //   onnxruntime-node                a native addon         → native/
    //   @anthropic-ai/claude-agent-sdk  spawns its own program → node_modules/
    // External means "not inlined", NOT "not shipped". Treating the SDK as
    // something the host would supply is what left every installed host
    // unable to run a single turn.
    //
    // chromium-bidi is a THIRD exception, but of a different kind: it is
    // never shipped at all. playwright-core's bidiOverCdp module (the BiDi-
    // over-CDP compatibility shim Playwright itself only reaches for from
    // modes this host's browser automation never selects — plain CDP
    // launch/connect, no isolated-context/BiDi path) lazily `require`s it
    // behind an `__esm` init function esbuild cannot prove is dead, so
    // bundling fails resolving a package that genuinely isn't installed.
    // External leaves the `require(...)` as a real runtime require instead
    // of a bundle-time resolve — safe exactly because that init function is
    // never actually called.
    //
    // fsevents is the same kind again, macOS only: playwright's optional
    // native file-watcher dependency, installed only on a Mac, so only the
    // darwin build tried to bundle its `.node` binary and failed ("No loader
    // is configured for .node files"), taking the whole host lane down with
    // it. The watcher belongs to playwright's test runner, which the host
    // never starts; verified 2026-10-04 that the darwin-arm64 bundle builds
    // and loads with it external.
    //
    // sherpa-onnx-node is the same kind as fsevents: a native `.node` addon
    // (per-platform sibling package) that esbuild cannot bundle, taking every
    // lane down with "No loader is configured for .node files". It backs only
    // the opt-in Parakeet dictation engines, which are gated on PARAKEET_*_DIR
    // model dirs and are not part of the artifact; a host that selects one
    // without the addon installed fails loudly at its import.
    //
    // playwright-core is the fourth: it is shipped beside the bundle (see
    // copyPlaywrightCore) because it locates its own package.json as
    // `path.join(__dirname, '..')`, which only holds while it sits one folder
    // inside its package. Flattened into host.mjs that resolves to the parent
    // of the install directory and every browser tool dies with MODULE_NOT_FOUND.
    //
    // sherpa-onnx-node is the fifth: its loader statically requires the
    // per-platform `.node` addon, which esbuild cannot bundle ("No loader is
    // configured for .node files"). It is shipped beside the bundle with its
    // platform package (see copySherpaOnnx).
    external: [
      'onnxruntime-node',
      '@anthropic-ai/claude-agent-sdk',
      'chromium-bidi/*',
      'fsevents',
      'sherpa-onnx-node',
      'playwright-core',
      'playwright-core/*',
      '@vscode/ripgrep',
      'sherpa-onnx-node',
      // dbus-next (Linux Screen control) requires these only for X11 autolaunch bus addresses
      // and abstract sockets; the host always passes an explicit session bus address.
      'x11',
      'usocket',
    ],
    banner: {
      // The bundle is ESM but some dependencies reach for CJS globals.
      js: [
        "import { createRequire as __patchCreateRequire } from 'node:module';",
        "import { fileURLToPath as __patchFileURLToPath } from 'node:url';",
        "import { dirname as __patchDirname } from 'node:path';",
        'const require = __patchCreateRequire(import.meta.url);',
        'const __filename = __patchFileURLToPath(import.meta.url);',
        'const __dirname = __patchDirname(__filename);',
      ].join('\n'),
    },
    logLevel: 'warning',
  });
}

/**
 * Replace byte-identical regular files in `dir` (not recursive) with relative
 * symlinks to the one with the longest name (the fully versioned one). Run before
 * signing: the signer skips symlinks, so the library is signed once, and the
 * soname still resolves. Returns the number of files replaced.
 */
export function linkDuplicateFiles(dir) {
  const byHash = new Map();
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    const st = lstatSync(p);
    if (!st.isFile() || st.size < 1024 * 1024) continue; // only big files are worth it
    const hash = createHash('sha256').update(readFileSync(p)).digest('hex');
    byHash.set(hash, [...(byHash.get(hash) ?? []), name]);
  }
  let replaced = 0;
  for (const names of byHash.values()) {
    if (names.length < 2) continue;
    const keep = [...names].sort((a, b) => b.length - a.length || a.localeCompare(b))[0];
    for (const name of names) {
      if (name === keep) continue;
      rmSync(join(dir, name));
      symlinkSync(keep, join(dir, name));
      replaced++;
    }
  }
  return replaced;
}

/** Copy the platform's onnxruntime-node into `native/`. */
function copyNativeAddons(vendor, t, outDir) {
  const src = requireDir(join(vendor, 'onnxruntime-node'), 'vendored onnxruntime-node');
  const prebuilt = requireDir(join(src, t.target), `onnxruntime-node prebuild for ${t.target}`);
  const dest = join(outDir, 'native', 'onnxruntime-node');
  mkdirSync(dest, { recursive: true });
  copyFileSync(join(src, 'package.json'), join(dest, 'package.json'));
  cpSync(join(src, 'dist'), join(dest, 'dist'), { recursive: true });
  // onnxruntime-node's binding.js requires
  // `../bin/napi-v6/<process.platform>/<process.arch>/onnxruntime_binding.node`
  // relative to dist/, so the prebuild lands at exactly that path.
  const binDir = join(dest, 'bin', 'napi-v6', t.platform, t.arch);
  mkdirSync(binDir, { recursive: true });
  cpSync(prebuilt, binDir, { recursive: true });
  // The prebuild carries its library under both its full and its soname name,
  // as two regular files: 38 MB twice (and again when it is signed).
  linkDuplicateFiles(binDir);
  // Its one runtime dependency is pure JS and platform-independent.
  const common = requireDir(
    join(
      REPO_ROOT,
      'node_modules',
      '.pnpm',
      'onnxruntime-common@1.26.0',
      'node_modules',
      'onnxruntime-common',
    ),
    'onnxruntime-common (run pnpm install)',
  );
  const commonDest = join(dest, 'node_modules', 'onnxruntime-common');
  mkdirSync(dirname(commonDest), { recursive: true });
  cpSync(common, commonDest, { recursive: true, dereference: true });
  return binDir;
}

/**
 * Copy the agent SDK into the artifact's own `node_modules`, so the host's
 * bare `import('@anthropic-ai/claude-agent-sdk')` resolves from beside
 * `host.mjs` on any host.
 *
 * It is external to the BUNDLE because it spawns its own program files and
 * cannot be flattened into one .mjs — not because it belongs to the host. It
 * is an ordinary library dependency of the host, and treating it as the
 * host's problem is what left every installed host unable to run a turn:
 * an artifact has no node_modules on any parent of its program, so a bare
 * specifier could never have resolved to anything.
 *
 * The per-platform `claude-agent-sdk-<os>-<arch>` packages are deliberately NOT
 * copied: each is a ~200 MB Claude Code binary, and the host runs the
 * host's own `claude` instead, passed as `pathToClaudeCodeExecutable`
 * (spec/02 § Agent backends — "so a host runs the same `claude` the user runs").
 * ~4 MB of library travels; the CLI does not.
 */
function copyAgentSdk(outDir) {
  const require = createRequire(join(DAEMON, 'package.json'));
  let entry;
  try {
    entry = require.resolve('@anthropic-ai/claude-agent-sdk');
  } catch (err) {
    die(`@anthropic-ai/claude-agent-sdk is not installed (run pnpm install): ${err.message}`);
  }
  // …/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs → the package root.
  const pkgRoot = dirname(entry);
  const scopeRoot = dirname(pkgRoot); // …/@anthropic-ai
  const nodeModules = dirname(scopeRoot); // …/node_modules
  const dest = join(outDir, 'node_modules');

  cpSync(pkgRoot, join(dest, '@anthropic-ai', 'claude-agent-sdk'), {
    recursive: true,
    dereference: true,
  });
  // Its own runtime dependencies, as pnpm laid them out beside it. The platform
  // binaries are skipped by name — they are the one thing that must not travel.
  for (const name of ['@anthropic-ai/sdk', '@modelcontextprotocol/sdk', 'zod']) {
    const src = join(nodeModules, name);
    if (!existsSync(src)) {
      die(`the agent SDK's dependency ${name} is not beside it at ${src} (run pnpm install)`);
    }
    cpSync(src, join(dest, name), { recursive: true, dereference: true });
  }
  if (!existsSync(join(dest, '@anthropic-ai', 'claude-agent-sdk', 'package.json'))) {
    die('the agent SDK did not land in the artifact');
  }
}

/**
 * Copy playwright-core into the artifact's `node_modules`, so the bundle's
 * `require('playwright-core')` resolves to a package with its own package.json
 * and `lib/` around it. It has no runtime dependencies of its own.
 */
export function copyPlaywrightCore(outDir) {
  const require = createRequire(join(DAEMON, 'package.json'));
  let pkgJson;
  try {
    // `playwright` is the host's dependency; playwright-core is its sibling.
    const playwright = dirname(require.resolve('playwright/package.json'));
    pkgJson = createRequire(join(playwright, 'package.json')).resolve(
      'playwright-core/package.json',
    );
  } catch (err) {
    die(`playwright-core is not installed (run pnpm install): ${err.message}`);
  }
  const dest = join(outDir, 'node_modules', 'playwright-core');
  cpSync(dirname(pkgJson), dest, { recursive: true, dereference: true });
  if (!existsSync(join(dest, 'package.json'))) die('playwright-core did not land in the artifact');
}

/**
 * Put @vscode/ripgrep and the target's rg package, from the vendor directory,
 * into the artifact's `node_modules`: the host's file search runs on that
 * binary and @vscode/ripgrep resolves it from beside the bundle. The rg is the
 * target's own, never the one the install machine downloaded for itself.
 */
export function copyRipgrep(vendor, outDir, t) {
  const require = createRequire(join(DAEMON, 'package.json'));
  const mainDir = dirname(dirname(require.resolve('@vscode/ripgrep')));
  const installed = JSON.parse(readFileSync(join(mainDir, 'package.json'), 'utf8')).version;
  const src = requireDir(join(vendor, 'ripgrep', t.target), `vendored ripgrep for ${t.target}`);
  const vendored = JSON.parse(readFileSync(join(src, 'package.json'), 'utf8')).version;
  if (vendored !== installed) {
    die(`vendored ripgrep ${vendored} is not the @vscode/ripgrep ${installed} the host depends on`);
  }
  if (!existsSync(join(src, 'bin', 'rg'))) die(`vendored ripgrep for ${t.target} has no bin/rg`);
  const dest = join(outDir, 'node_modules', '@vscode');
  cpSync(mainDir, join(dest, 'ripgrep'), { recursive: true, dereference: true });
  cpSync(src, join(dest, `ripgrep-${t.platform}-${t.arch}`), { recursive: true });
}

/**
 * Copy sherpa-onnx-node and this platform's addon package into the artifact's
 * `node_modules`, side by side: the loader requires `../sherpa-onnx-<os>-<arch>`.
 */
function copySherpaOnnx(outDir, t) {
  const require = createRequire(join(DAEMON, 'package.json'));
  let pkgJson;
  try {
    pkgJson = require.resolve('sherpa-onnx-node/package.json');
  } catch (err) {
    die(`sherpa-onnx-node is not installed (run pnpm install): ${err.message}`);
  }
  const platformPkg = `sherpa-onnx-${t.platform}-${t.arch}`;
  const version = JSON.parse(readFileSync(pkgJson, 'utf8')).version;
  // pnpm installs only the addon for the host it runs on, so a cross-arch
  // target (linux-arm64 built on an x64 runner) is fetched from the registry at
  // the exact version sherpa-onnx-node was installed at.
  const fetchDir = mkdtempSync(join(tmpdir(), 'sherpa-'));
  try {
    execFileSync('npm', ['pack', `${platformPkg}@${version}`, '--pack-destination', fetchDir], {
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    const tgz = readdirSync(fetchDir).find((n) => n.endsWith('.tgz'));
    if (!tgz) die(`npm pack ${platformPkg}@${version} produced no tarball`);
    execFileSync('tar', ['-xzf', join(fetchDir, tgz), '-C', fetchDir]);
  } catch (err) {
    die(`could not fetch ${platformPkg}@${version}: ${err.message}`);
  }
  const dest = join(outDir, 'node_modules');
  cpSync(dirname(pkgJson), join(dest, 'sherpa-onnx-node'), { recursive: true, dereference: true });
  cpSync(join(fetchDir, 'package'), join(dest, platformPkg), { recursive: true });
  rmSync(fetchDir, { recursive: true, force: true });
  if (!existsSync(join(dest, platformPkg, 'sherpa-onnx.node'))) {
    die(`${platformPkg} has no sherpa-onnx.node`);
  }
}

/**
 * macOS: every Mach-O in the artifact is signed with the project identity,
 * hardened runtime ON. The entitlements are not optional — V8 JITs, and without
 * `allow-jit` the signed Node dies at startup with "Failed to reserve virtual
 * memory for CodeRange" while still passing `codesign --verify`.
 */
function codesignMacArtifact(outDir, machos) {
  const identity = process.env.PATCH_CODESIGN_IDENTITY ?? process.env.CSC_NAME;
  if (!identity) {
    die(
      'PATCH_CODESIGN_IDENTITY (or CSC_NAME) is not set — the macOS artifact must be signed ' +
        'with the project signing identity, which is what the self-update path verifies.',
    );
  }
  const entitlements =
    process.env.PATCH_CODESIGN_ENTITLEMENTS ?? join(DAEMON, 'installer', 'host-entitlements.plist');
  if (!entitlements || !existsSync(entitlements)) {
    die(
      'PATCH_CODESIGN_ENTITLEMENTS must point at the daemon entitlements plist ' +
        '(com.apple.security.cs.allow-jit + allow-unsigned-executable-memory + ' +
        'disable-library-validation). Signing --options runtime without it produces an ' +
        'artifact that verifies and then refuses to start.',
    );
  }
  for (const file of machos) {
    // The runtime's signing identifier must be the host app's bundle id: the
    // installer wraps it in a .app with that id, and TCC stores Allow against
    // the bundle id but checks it against the signing identifier. If the two
    // differ, every Allow is recorded and then never matches, so macOS
    // re-prompts on every child process. Exactly one --identifier: codesign
    // takes the last, which is how an earlier stray one silently won.
    sh('codesign', [
      '--force',
      timestampFlag(identity),
      '--identifier',
      basename(file) === 'node' ? HOST_APP_BUNDLE_ID : basename(file),
      '--options',
      'runtime',
      '--entitlements',
      entitlements,
      '--sign',
      identity,
      file,
    ]);
    sh('codesign', ['--verify', '--strict', '--verbose=2', file]);
  }
  return identity;
}

/**
 * Tar `<outRoot>/<name>` into `<name>.tar.gz` and sign its sha256 with the
 * project key (detached `.sig` beside it). Used for the host and for voice.
 */
async function packSigned(outRoot, name, key) {
  const tar = join(outRoot, `${name}.tar.gz`);
  rmSync(tar, { force: true });
  // COPYFILE_DISABLE stops macOS bsdtar writing an AppleDouble `._<file>` next
  // to every entry. Those resource forks travel inside the tarball and get
  // materialised on extraction, so a Linux install ends up with `._SKILL.md`
  // in the user's skills directory and `._patch-tools-server.js` in bin — junk
  // in shipped directories, and hundreds of lines of `LIBARCHIVE.xattr` noise
  // scrolling past during a `curl … | sh`.
  // COPYFILE_DISABLE stops the AppleDouble `._<file>` sidecars; --no-xattrs
  // stops bsdtar storing the xattrs THEMSELVES, which is the other half — an
  // install on Linux otherwise prints a `LIBARCHIVE.xattr.com.apple.provenance`
  // warning per entry, ~200 lines of noise scrolling past a `curl … | sh`.
  sh('tar', ['--no-xattrs', '-czf', tar, '-C', outRoot, name], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
  const digest = sha256(tar);
  const signature = Buffer.from(
    await ed.signAsync(new Uint8Array(Buffer.from(digest, 'hex')), key.seed),
  ).toString('base64url');
  writeFileSync(`${tar}.sig`, `${signature}\n`);
  return { bytes: statSync(tar).size, sha256: digest, sig: signature };
}

/**
 * The voice component for one target: onnxruntime-node (native/), sherpa-onnx
 * (node_modules/), silero_vad.onnx and smart_turn.onnx, laid out as the host
 * reads them from `<patchHome>/components/voice/` (voiceComponent.ts). On macOS
 * every Mach-O in it is signed with the project identity like the host's own,
 * since the host loads them under the hardened runtime.
 */
async function buildVoice(t, ctx) {
  const { vendor, info, outRoot, key } = ctx;
  const name = `patch-voice-${info.version}-${t.target}`;
  const outDir = join(outRoot, name);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  copyNativeAddons(vendor, t, outDir);
  copySherpaOnnx(outDir, t);
  for (const model of ['silero_vad.onnx', 'smart_turn.onnx']) {
    const src = join(vendor, 'models', model);
    if (!existsSync(src)) die(`${model} not found at ${src}`);
    copyFileSync(src, join(outDir, model));
  }

  if (t.platform === 'darwin') {
    if (process.platform !== 'darwin') {
      die('the darwin-arm64 voice component must be built on macOS — codesign lives there');
    }
    const machos = machOFiles(outDir);
    for (const want of ['onnxruntime_binding.node', 'sherpa-onnx.node']) {
      if (!machos.some((f) => basename(f) === want)) die(`no ${want} to sign in ${outDir}`);
    }
    codesignMacArtifact(outDir, machos);
  }

  const packed = await packSigned(outRoot, name, key);
  return { file: `${name}.tar.gz`, ...packed };
}

async function buildTarget(t, ctx) {
  const { vendor, esb, info, outRoot, key } = ctx;
  const name = `patch-host-${info.version}-${t.target}`;
  const outDir = join(outRoot, name);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  // 1. one bundled program file + the MCP child + the installer program
  await bundle(esb, join(DAEMON, 'src', 'hostEntry.ts'), join(outDir, 'host.mjs'));
  await bundle(
    esb,
    join(DAEMON, 'src', 'bin', 'patch-tools-server.ts'),
    join(outDir, 'bin', 'patch-tools-server.js'),
  );
  await bundle(
    esb,
    join(DAEMON, 'src', 'bin', 'turn-runner.ts'),
    join(outDir, 'bin', 'turn-runner.js'),
  );
  await bundle(esb, join(DAEMON, 'src', 'installer', 'entry.ts'), join(outDir, 'install.mjs'));

  // 2. the pinned Node runtime
  const nodeBin = nodeBinaryFor(vendor, t);
  copyFileSync(nodeBin, join(outDir, 'node'));
  chmodSync(join(outDir, 'node'), 0o755);

  // 3b. the agent SDK, beside the bundle, so the host's bare import resolves
  // on a host that has nothing installed but this artifact.
  copyAgentSdk(outDir);
  copyPlaywrightCore(outDir);
  copyRipgrep(vendor, outDir, t);

  // 5. the patch CLI itself. The artifact shipped the patch-cli SKILL — which
  // tells every chat on the host to run `patch chats list` and friends — but
  // no `patch` binary, so the skill's first instruction failed on a freshly
  // installed host. Ship the program the skill documents.
  await bundle(
    esb,
    join(REPO_ROOT, 'packages', 'cli', 'src', 'index.ts'),
    join(outDir, 'bin', 'patch.js'),
  );

  // 6. the patch-cli skill the install writes into the user's skills directory
  cpSync(join(DAEMON, 'skill'), join(outDir, 'skill'), { recursive: true });

  // 6b. the voice sidecars' SOURCE — a few KB of Python each, and none of the
  // ~2 GB of wheels they need. Those are built per host when the user
  // installs the component (spec/02 § Optional components); the source has to
  // be here for there to be anything to build. Without it an artifact-installed
  // host could download 340 MB of Kokoro weights and still never say a word,
  // because the program that reads them existed only in the docker image.
  for (const sidecar of ['kokoro', 'whisper']) {
    const src = requireDir(
      join(REPO_ROOT, 'packages', `${sidecar}-sidecar`),
      `${sidecar} sidecar source`,
    );
    cpSync(src, join(outDir, 'sidecars', sidecar), {
      recursive: true,
      // A developer's local venv and caches are not part of the artifact.
      filter: (p) => !/(^|\/)(\.venv|__pycache__|\.pytest_cache)(\/|$)/.test(p),
    });
  }

  // 7. the installer entry
  copyFileSync(join(DAEMON, 'installer', 'install'), join(outDir, 'install'));
  chmodSync(join(outDir, 'install'), 0o755);

  // 8. the stamp: version, source commit, build instant, target
  writeFileSync(
    join(outDir, 'build-info.json'),
    `${JSON.stringify(
      {
        version: info.version,
        gitSha: info.gitSha,
        builtAt: info.builtAt,
        target: t.target,
        nodeVersion: NODE_VERSION,
      },
      null,
      2,
    )}\n`,
  );

  // 8. signing
  let codesignIdentity;
  if (t.platform === 'darwin') {
    if (process.platform !== 'darwin') {
      die('the darwin-arm64 artifact must be built on macOS — codesign lives there');
    }
    // Every Mach-O, `node` last: it becomes the host app's executable, and the
    // libraries it loads are signed first.
    const machos = machOFiles(outDir).filter((f) => f !== join(outDir, 'node'));
    codesignIdentity = codesignMacArtifact(outDir, [...machos, join(outDir, 'node')]);
    signHostApp(outDir, codesignIdentity);
  }

  // 9. the tarball + its detached project signature
  const tarball = await packSigned(outRoot, name, key);

  // 10. the voice component, its own tarball (see buildVoice)
  const voice = await buildVoice(t, ctx);

  return {
    target: t.target,
    file: `${name}.tar.gz`,
    dir: outDir,
    bytes: tarball.bytes,
    sha256: tarball.sha256,
    sig: tarball.sig,
    voice,
    ...(codesignIdentity ? { codesignIdentity } : {}),
  };
}

export async function buildHostArtifacts(opts = {}) {
  const vendor = vendorRoot();
  const key = signingKey();
  const info = buildInfo();
  const esb = await esbuild();
  const outRoot = resolve(
    opts.outDir ?? process.env.PATCH_BUILD_OUT ?? join(REPO_ROOT, 'dist', 'host'),
  );
  mkdirSync(outRoot, { recursive: true });

  const only = opts.only ?? process.env.PATCH_BUILD_TARGETS?.split(',').filter(Boolean);
  const targets = only ? TARGETS.filter((t) => only.includes(t.target)) : TARGETS;
  if (targets.length === 0) die(`no known targets in ${only?.join(',')}`);

  const artifacts = [];
  for (const t of targets) {
    process.stdout.write(`build:host: ${t.target}…\n`);
    artifacts.push(await buildTarget(t, { vendor, esb, info, outRoot, key }));
  }

  const manifest = {
    version: info.version,
    gitSha: info.gitSha,
    builtAt: info.builtAt,
    signingPublicKey: key.publicKey,
    artifacts: artifacts.map(({ dir: _dir, ...rest }) => rest),
  };
  writeFileSync(join(outRoot, 'host-latest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  copyFileSync(join(DAEMON, 'installer', 'curl-install.sh'), join(outRoot, 'install.sh'));
  return { outRoot, manifest, artifacts };
}

if (isMain(import.meta.url)) {
  const { outRoot, manifest } = await buildHostArtifacts();
  process.stdout.write(`build:host: ${manifest.artifacts.length} artifact(s) in ${outRoot}\n`);
  for (const a of manifest.artifacts) {
    process.stdout.write(
      `  ${a.target}  ${a.file}  ${(a.bytes / 1e6).toFixed(1)} MB  ${a.sha256.slice(0, 12)}…\n`,
    );
  }
}
