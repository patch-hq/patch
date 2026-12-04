// Vitest globalSetup shared by every package: each run gets its own TMPDIR and
// removes it when the run ends, so tests that mkdtemp under os.tmpdir() and
// never clean up no longer fill /tmp (an 8 GB tmpfs on the server).
// Workers inherit TMPDIR because globalSetup runs before they are spawned.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let runDir = '';
let previous: string | undefined;

export function setup(): void {
  // macOS: tmpdir() is /var/folders/xx/<30 chars>/T, a symlink into /private. Its
  // length pushes a unix socket path past sun_path's 104 bytes (listen EINVAL),
  // and the symlink makes a path a test builds differ from the realpath the code
  // under test reports. Use the real, short /private/tmp instead.
  const base = process.platform === 'darwin' ? realpathSync('/tmp') : tmpdir();
  mkdirSync(base, { recursive: true });
  runDir = mkdtempSync(join(base, 'patch-vitest-run-'));
  previous = process.env['TMPDIR'];
  process.env['TMPDIR'] = runDir;
}

export function teardown(): void {
  if (previous === undefined) delete process.env['TMPDIR'];
  else process.env['TMPDIR'] = previous;
  if (runDir) rmSync(runDir, { recursive: true, force: true });
}
