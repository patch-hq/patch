// This computer's fixed identity for the server's device list (spec/10 §
// Surface linking): the operating system's own machine id, hashed with an
// app-specific prefix so the raw id never leaves the machine. Signing in again
// on this computer, or reinstalling the app, lands on the same entry.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export type Run = (cmd: string, args: string[]) => string;
export type ReadText = (path: string) => string;

const run: Run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' });
const readText: ReadText = (path) => readFileSync(path, 'utf8');

/** The OS's machine id: macOS's platform UUID, Windows' MachineGuid, Linux's machine-id. */
export function rawMachineId(
  platform: NodeJS.Platform = process.platform,
  deps: { run?: Run; readText?: ReadText } = {},
): string {
  const exec = deps.run ?? run;
  const read = deps.readText ?? readText;
  let id: string | undefined;
  if (platform === 'darwin') {
    id = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(
      exec('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']),
    )?.[1];
  } else if (platform === 'win32') {
    id = /MachineGuid\s+REG_SZ\s+(\S+)/.exec(
      exec('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid']),
    )?.[1];
  } else {
    for (const path of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
      try {
        id = read(path).trim() || undefined;
      } catch {
        // try the next place
      }
      if (id) break;
    }
  }
  if (!id) throw new Error(`This computer has no machine id to identify it by (${platform})`);
  return id;
}

/** The id Patch uses for this computer. */
export function machineId(
  platform: NodeJS.Platform = process.platform,
  deps: { run?: Run; readText?: ReadText } = {},
): string {
  return createHash('sha256')
    .update(`patch-device:${rawMachineId(platform, deps)}`)
    .digest('hex');
}
