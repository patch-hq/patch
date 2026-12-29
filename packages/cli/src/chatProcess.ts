// Whether a chat's agent started this process. Read from the processes above it, whose environment a
// command run by the agent cannot change; its own environment it can.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const CHAT_VAR = 'PATCH_CHAT_BEARER=';

/** The parent of each process, and whether one was started with a chat's token. */
export interface ProcessTable {
  parentOf(pid: number): number | undefined;
  carriesChat(pids: number[]): boolean;
}

function proc(path: string): string | undefined {
  try {
    return readFileSync(path, 'latin1');
  } catch (err) {
    // The process has gone, or belongs to another user and so to no chat.
    if (['ENOENT', 'ESRCH', 'EACCES', 'EPERM'].includes((err as NodeJS.ErrnoException).code ?? ''))
      return undefined;
    throw err;
  }
}

const linux: ProcessTable = {
  parentOf(pid) {
    // `pid (name) S ppid …`: a name may hold spaces and brackets.
    const stat = proc(`/proc/${pid}/stat`);
    return stat === undefined
      ? undefined
      : Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
  },
  carriesChat: (pids) =>
    pids.some((pid) =>
      proc(`/proc/${pid}/environ`)
        ?.split('\0')
        .some((v) => v.startsWith(CHAT_VAR)),
    ),
};

const ps = (...args: string[]): string =>
  execFileSync('/bin/ps', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

function macos(): ProcessTable {
  const parents = new Map(
    ps('-axo', 'pid=,ppid=')
      .trim()
      .split('\n')
      .map((line) => line.trim().split(/\s+/).map(Number) as [number, number]),
  );
  return {
    parentOf: (pid) => parents.get(pid),
    carriesChat: (pids) =>
      ps('eww', '-o', 'command=', '-p', pids.join(',')).includes(` ${CHAT_VAR}`),
  };
}

export function startedByChat(
  // Windows keeps a process's environment to itself: there the agent's own environment is all there is.
  table: ProcessTable | undefined = process.platform === 'linux'
    ? linux
    : process.platform === 'darwin'
      ? macos()
      : undefined,
  from: number = process.ppid,
): boolean {
  if (table === undefined) return false;
  const above: number[] = [];
  for (
    let pid: number | undefined = from;
    pid !== undefined && pid > 1;
    pid = table.parentOf(pid)
  ) {
    if (above.includes(pid)) break;
    above.push(pid);
  }
  return above.length > 0 && table.carriesChat(above);
}
