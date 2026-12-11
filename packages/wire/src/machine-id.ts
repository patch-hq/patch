// Node only: the machine's own id, as a salted hash a host and a server on the same machine agree on.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const SALT = 'patch.machine-id.v1';

/** The id the OS gives this machine (macOS IOPlatformUUID, Linux /etc/machine-id); undefined where it cannot be read. */
export function readMachineId(
  platform: NodeJS.Platform = process.platform,
  run: (cmd: string, args: string[]) => string = (cmd, args) =>
    execFileSync(cmd, args, { encoding: 'utf8' }),
  read: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): string | undefined {
  try {
    if (platform === 'darwin') {
      const out = run('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']);
      return /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(out)?.[1];
    }
    if (platform === 'linux') return read('/etc/machine-id').trim() || undefined;
  } catch {
    return undefined;
  }
  return undefined;
}

/** What is reported and compared: the id is never sent itself. Undefined when the machine has none readable. */
export function hashedMachineId(id: string | undefined): string | undefined {
  return id === undefined ? undefined : createHash('sha256').update(`${SALT}:${id}`).digest('hex');
}
