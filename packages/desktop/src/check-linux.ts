// The device check on Linux: polkit's own window asks for the person's password, then the
// sealed device key signs (device-key.ts). `pkcheck` is run for this app's own process, named
// by pid, start time and uid, so polkit asks the agent of this app's session. Exit codes are
// pkcheck(1): 0 passed, 1 not authorised, 2 no agent to ask, 3 the window was dismissed, 126
// the arguments were malformed, 127 an error. polkit lets only a trusted caller pass details
// (polkitbackendinteractiveauthority.c), so the window's sentence is fixed in the policy file.

import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import type { DeviceKey } from './device-key';
import type { CheckBackend, CheckStatus } from './check-backend';

export const POLKIT_ACTION = 'dev.patchhq.app.check';
export const POLICY_FILE = `/usr/share/polkit-1/actions/${POLKIT_ACTION}.policy`;

export interface Ran {
  /** The exit code, or the error's code (`ENOENT`) when the program could not run. */
  code: number | string | null;
  stderr: string;
}

export const runCommand = (cmd: string, args: string[]): Promise<Ran> =>
  new Promise((resolve) => {
    execFile(cmd, args, { encoding: 'utf8' }, (err, _stdout, stderr) => {
      resolve({ code: err ? ((err as NodeJS.ErrnoException).code ?? null) : 0, stderr });
    });
  });

/** The process's start time in clock ticks since boot: field 22 of /proc/<pid>/stat. */
export function startTimeFrom(stat: string): string {
  // The program's name is field 2, in brackets, and may hold spaces and brackets itself.
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const start = fields[19];
  if (start === undefined || !/^\d+$/.test(start))
    throw new Error('Could not read this process’s start time.');
  return start;
}

export function pkcheckArgs(pid: number, start: string, uid: number): string[] {
  return [
    '--action-id',
    POLKIT_ACTION,
    '--process',
    `${pid},${start},${uid}`,
    '--allow-user-interaction',
  ];
}

export function linuxCheck(deps: {
  run: (cmd: string, args: string[]) => Promise<Ran>;
  policyInstalled: () => boolean;
  /** pid, start time and uid of this app's own process. */
  self: () => { pid: number; start: string; uid: number };
  deviceKey: () => DeviceKey;
}): CheckBackend {
  const status = async (): Promise<CheckStatus> => {
    const ran = await deps.run('pkcheck', ['--version']);
    if (ran.code === 'ENOENT') return 'unsupported';
    if (ran.code !== 0)
      throw new Error(`pkcheck would not run (${ran.code}): ${ran.stderr.trim()}`);
    return deps.policyInstalled() ? 'ready' : 'no-policy';
  };
  return {
    kind: 'ed25519',
    status,
    async sign(message) {
      const now = await status();
      if (now !== 'ready') {
        throw new Error(
          now === 'unsupported'
            ? 'This computer has no polkit, which the check needs to ask for your password.'
            : 'Patch’s polkit policy is not installed. Install Patch from its .deb package to use the check.',
        );
      }
      const { pid, start, uid } = deps.self();
      const ran = await deps.run('pkcheck', pkcheckArgs(pid, start, uid));
      const said = ran.stderr.trim();
      switch (ran.code) {
        case 0: {
          const key = deps.deviceKey();
          return { signature: key.sign(message), publicKey: key.publicKey };
        }
        case 3:
          return 'cancelled';
        case 2:
          throw new Error(
            'There is no password window to ask you in: no polkit agent is running on this desktop.',
          );
        case 1:
          throw new Error(
            `Your password was not accepted, or this session may not approve.${said ? ` (${said})` : ''}`,
          );
        default:
          throw new Error(`pkcheck failed (${ran.code})${said ? `: ${said}` : ''}`);
      }
    },
  };
}

export const policyInstalled = (): boolean => existsSync(POLICY_FILE);

export const selfProcess = (): { pid: number; start: string; uid: number } => ({
  pid: process.pid,
  start: startTimeFrom(readFileSync(`/proc/${process.pid}/stat`, 'utf8')),
  uid: process.getuid?.() ?? -1,
});
