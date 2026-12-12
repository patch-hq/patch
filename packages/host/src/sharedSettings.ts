// A host's half of the shared settings (spec/01 § Settings).
//
// The server owns every setting that is not tied to one host and sends each
// host a `settings.snapshot`. This module holds the pieces of applying one that
// are not wiring: how a login this host already held is read back out so it can
// be sent to the server once.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** The keyring entry name Codex keeps a CODEX_HOME's login under. */
export function codexKeyringUser(home: string): string {
  return `cli|${createHash('sha256').update(home).digest('hex').slice(0, 16)}`;
}

/**
 * A Codex login's `auth.json` as Codex holds it for `home`: the file when Codex
 * stores to files, the OS keyring when it does not. Undefined when there is
 * none. The keyring is read with the platform's own tool, because the value is
 * Codex's and patch holds no copy of its own. The tool runs off the event loop:
 * a keyring that blocks must not stall the host.
 */
export async function readCodexAuth(
  home: string,
  run: (cmd: string, args: string[]) => Promise<string> = async (cmd, args) =>
    (await execFileAsync(cmd, args, { encoding: 'utf8', timeout: 10_000 })).stdout,
): Promise<string | undefined> {
  const file = join(home, 'auth.json');
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const user = codexKeyringUser(home);
  try {
    const out =
      process.platform === 'darwin'
        ? await run('security', ['find-generic-password', '-s', 'Codex Auth', '-a', user, '-w'])
        : await run('secret-tool', ['lookup', 'service', 'Codex Auth', 'username', user]);
    return out.trim() === '' ? undefined : out.trim();
  } catch {
    return undefined;
  }
}

/** Write a Codex login where a file-store Codex reads it. */
export function writeCodexAuth(home: string, authJson: string): void {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const file = join(home, 'auth.json');
  const tmp = `${file}.tmp.${process.pid}`;
  writeFileSync(tmp, authJson, { mode: 0o600 });
  renameSync(tmp, file);
}
