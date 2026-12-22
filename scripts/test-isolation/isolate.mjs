// Every test run gets a machine of its own: its own home folder, temp folder and
// XDG folders, no pointer to an installed Patch, and no reach into the user's
// service manager. A run on a box that also runs Patch, as the same user, then
// cannot find that install's keys, units or sockets, and cannot stop, restart or
// signal its services (22 Dec: a scripts run on the production server restarted
// patch-server a dozen times and wrote test keys into its key folder).
//
// Every child a test spawns inherits this, because it is set before the test
// processes start. A test that needs a service manager puts its own stub first
// on PATH, which wins over the refusing one here.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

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
  'PATCH_TURN_TAG',
  'PATCH_WORK_SLICE',
  // The user's session bus is how systemd-run and `systemctl --user` reach the
  // user's manager even when called by absolute path.
  'DBUS_SESSION_BUS_ADDRESS',
];

const SERVICE_MANAGERS = ['systemctl', 'systemd-run', 'launchctl'];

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
  const home = join(runDir, 'home');
  const runtime = join(runDir, 'runtime');
  const bin = join(runDir, 'bin');
  for (const dir of [home, runtime, bin]) mkdirSync(dir, { mode: 0o700 });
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

  return () => {
    for (const name of Object.keys(env)) if (!(name in previous)) delete env[name];
    Object.assign(env, previous);
    rmSync(runDir, { recursive: true, force: true });
  };
}
