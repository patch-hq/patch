// Every test run gets a machine of its own: its own home folder, temp folder and
// XDG folders, no pointer to an installed Patch, and a service manager that
// refuses. A run on a box that also runs Patch, as the same user, then cannot
// find that install's keys, units or sockets, and cannot stop, restart or signal
// its services (22 Dec: a scripts run on the production server restarted
// patch-server a dozen times and wrote test keys into its key folder).
//
// Every child a test spawns inherits this, because it is set before the test
// processes start. A test that needs a service manager puts its own stub first
// on PATH, which wins over the refusing one here.

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Set on an isolated run, to the run's folder; a nested runner reuses the run. */
export const RUN_DIR_ENV = 'PATCH_TEST_RUN_DIR';

/**
 * What an installed Patch reads to find itself, and passes down to the agents and
 * shells it starts: a test started from a chat inherits all of these.
 */
const INSTALL_POINTERS = [
  'PATCH_HOME',
  'PATCH_CONFIG_DIR',
  'PATCH_SERVER_HOME',
  'PATCH_DATA_DIR',
  'PATCH_DOWNLOADS_DIR',
  'PATCH_KEY_DIR',
  'PATCH_SOCKET',
  'PATCH_INTERNAL_TOKEN',
  'PATCH_SERVICE_MANAGER',
  'PATCH_NODE',
  'PATCH_SERVER_URL',
  'PATCH_SERVER_WS_URL',
  'PATCH_HOST_SOCKET',
  'PATCH_HOST_LOCAL_KEY',
  'PATCH_HOST_LOCAL_KEY_FILE',
  'PATCH_HOST_NAME',
  'PATCH_CHAT_ID',
  'PATCH_CHAT_BEARER',
  'PATCH_WORK_SLICE',
];
// PATCH_TURN_TAG stays: it is how the chat that started the run finds what the run left when its turn ends.

const SERVICE_MANAGERS = ['systemctl', 'systemd-run', 'launchctl'];

/**
 * Homes live on disk in the checkout's ignored test output, not in the temp
 * folder: a home under /tmp is scratch to Patch's folder rules, and what a run
 * installs into its home (Codex, the Claude CLI) does not belong in a RAM disk.
 */
const HOMES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test-results');

/** Where Playwright keeps its browsers for the user `env` belongs to. */
function playwrightBrowsers(env) {
  const home = env['HOME'] ?? homedir();
  if (process.platform === 'darwin') return join(home, 'Library', 'Caches', 'ms-playwright');
  if (process.platform === 'win32') {
    return join(env['LOCALAPPDATA'] ?? join(home, 'AppData', 'Local'), 'ms-playwright');
  }
  return join(env['XDG_CACHE_HOME'] ?? join(home, '.cache'), 'ms-playwright');
}

/**
 * Isolates `env` (process.env by default) and returns the function that puts it
 * back and removes the run's folder. A run already isolated is left as it is.
 */
export function isolate(env = process.env) {
  if (env[RUN_DIR_ENV]) return () => {};
  // macOS: tmpdir() is /var/folders/xx/<30 chars>/T, a symlink into /private. Its
  // length pushes a unix socket path past sun_path's 104 bytes (listen EINVAL),
  // and the symlink makes a path a test builds differ from the realpath the code
  // under test reports. Use the real, short /private/tmp instead.
  const base = process.platform === 'darwin' ? realpathSync('/tmp') : tmpdir();
  mkdirSync(base, { recursive: true });
  const runDir = mkdtempSync(join(base, 'patch-test-run-'));
  mkdirSync(HOMES, { recursive: true });
  const home = mkdtempSync(join(HOMES, 'home-'));
  const runtime = join(runDir, 'runtime');
  const bin = join(runDir, 'bin');
  for (const dir of [runtime, bin]) mkdirSync(dir, { mode: 0o700 });
  for (const name of SERVICE_MANAGERS) {
    writeFileSync(
      join(bin, name),
      `#!/bin/sh\necho "test run: refused '${name} $*': tests may not drive this machine's service manager; put a stub first on PATH" >&2\nexit 1\n`,
      { mode: 0o755 },
    );
  }

  const previous = { ...env };
  for (const name of INSTALL_POINTERS) delete env[name];
  Object.assign(env, {
    // The browsers Playwright installed are this machine's tools, not Patch state.
    PLAYWRIGHT_BROWSERS_PATH: env['PLAYWRIGHT_BROWSERS_PATH'] ?? playwrightBrowsers(env),
    [RUN_DIR_ENV]: runDir,
    HOME: home,
    USERPROFILE: home,
    TMPDIR: runDir,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_STATE_HOME: join(home, '.local', 'state'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_RUNTIME_DIR: runtime,
    PATH: `${bin}${delimiter}${env['PATH'] ?? ''}`,
  });
  const ender = endWithRun(runDir);

  return () => {
    ender.stdin.end();
    for (const name of Object.keys(env)) if (!(name in previous)) delete env[name];
    Object.assign(env, previous);
    rmSync(runDir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  };
}

/** What ends every process of the run once the run has gone, by its folder (end-with-run.mjs). */
function endWithRun(runDir) {
  const ender = spawn(
    process.execPath,
    [join(dirname(fileURLToPath(import.meta.url)), 'end-with-run.mjs'), RUN_DIR_ENV, runDir],
    { detached: true, stdio: ['pipe', 'ignore', 'inherit'] },
  );
  ender.unref();
  ender.stdin.unref();
  return ender;
}
