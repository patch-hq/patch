// Commands that outlive the host: the half that `patch_watch` (watch.ts) and
// script jobs (jobExec.ts) share (spec/02 § Host restarts).
//
// A detached command runs in its own process group, its output going to a file,
// under a wrapper that records its exit code in a sidecar. The record the owner
// keeps on disk holds the pid, the OS start time of that pid, and the exit file.
// A restarted host reads that record and asks one question of it, `stateOf`:
// still running, finished (the sidecar says how), or lost (killed with the host
// or the machine; and whether the machine rebooted since). Every pid check goes
// through the start time, because after a reboot a recorded pid is soon some
// other process.

import { type ChildProcess, execFileSync, spawn, type SpawnOptions } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

/**
 * Runs its arguments as a command, then records the exit code in the sidecar
 * file named by the first. A group that is killed takes the wrapper with it and
 * no sidecar appears; that absence is how a killed run is told from a finished one.
 */
const EXIT_WRAPPER = 'f="$1"; shift; "$@"; c=$?; echo $c > "$f.tmp" && mv "$f.tmp" "$f"; exit $c';

/** Whether a process with this pid exists (one we may not signal still exists). */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Start time of a pid as `ps` prints it; undefined when there is no such process. */
export function processStart(pid: number): string | undefined {
  try {
    const out = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
    }).trim();
    return out === '' ? undefined : out;
  } catch {
    return undefined;
  }
}

/** When the machine booted (epoch ms), or undefined if the OS will not say. */
export function bootTime(): number | undefined {
  try {
    if (process.platform === 'linux') {
      const m = /^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'));
      return m ? Number(m[1]) * 1000 : undefined;
    }
    const out = execFileSync('sysctl', ['-n', 'kern.boottime'], { encoding: 'utf8' });
    const m = /sec = (\d+)/.exec(out);
    return m ? Number(m[1]) * 1000 : undefined;
  } catch {
    return undefined;
  }
}

/** What an owner records about a detached command. */
export interface DetachedRef {
  /** The wrapper, which is the process-group leader: its pid is the pgid. */
  pid: number;
  /** The OS's start time for `pid`; absent only for a record written before it was kept. */
  pidStart?: string | undefined;
  startedAt: number;
  exitFile: string;
}

/** The exit code in a sidecar: undefined when there is none, null when it is unreadable. */
export function readExitCode(exitFile: string): number | null | undefined {
  if (!existsSync(exitFile)) return undefined;
  const code = Number.parseInt(readFileSync(exitFile, 'utf8').trim(), 10);
  return Number.isNaN(code) ? null : code;
}

export type DetachedState =
  | { state: 'running' }
  /** Finished while no host was watching, or since; `code` is null when the sidecar is unreadable. */
  | { state: 'exited'; code: number | null }
  /** Gone with no sidecar: killed with the host or the machine. */
  | { state: 'lost'; rebooted: boolean };

export interface DetachedDeps {
  isAlive?(pid: number): boolean;
  processStart?(pid: number): string | undefined;
  bootTime?(): number | undefined;
  spawn?: typeof spawn;
}

export interface DetachedLaunch {
  /** The command and its arguments, run under the exit wrapper. */
  argv: string[];
  exitFile: string;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  /** [stdin, stdout, stderr]: files or 'ignore', never pipes the host holds. */
  stdio: SpawnOptions['stdio'];
}

export class DetachedProcesses {
  private readonly alive: (pid: number) => boolean;
  private readonly start: (pid: number) => string | undefined;
  private readonly boot: () => number | undefined;
  private readonly spawnFn: typeof spawn;
  /** Processes whose start time already matched their record, held while they stay alive: the poll asks again every few seconds and `ps` is a process spawn. */
  private readonly confirmed = new Set<string>();

  constructor(deps: DetachedDeps = {}) {
    this.alive = deps.isAlive ?? isAlive;
    this.start = deps.processStart ?? processStart;
    this.boot = deps.bootTime ?? bootTime;
    this.spawnFn = deps.spawn ?? spawn;
  }

  /** Start a command detached, in its own process group. The caller attaches an 'error' listener. */
  launch(l: DetachedLaunch): ChildProcess {
    return this.spawnFn('/bin/sh', ['-c', EXIT_WRAPPER, 'sh', l.exitFile, ...l.argv], {
      cwd: l.cwd,
      ...(l.env !== undefined ? { env: l.env } : {}),
      // Its own group: the whole run can be killed on a timeout, and the host's
      // own exit reaches none of it.
      detached: true,
      stdio: l.stdio,
    });
  }

  /** The start time to record next to a freshly spawned pid. */
  startOf(pid: number): string | undefined {
    return this.start(pid);
  }

  /**
   * Alive AND the same process the record names. A process that matched once is not asked of `ps` again while it stays
   * alive (the start time of a live pid does not change, and a pid is not reused while its process lives); `fresh`
   * asks `ps` regardless, for the one caller that acts on the answer.
   */
  isOurs(ref: Pick<DetachedRef, 'pid' | 'pidStart'>, fresh = false): boolean {
    const key = `${ref.pid}:${ref.pidStart}`;
    if (!this.alive(ref.pid)) {
      this.confirmed.delete(key);
      return false;
    }
    if (ref.pidStart === undefined) return true;
    if (!fresh && this.confirmed.has(key)) return true;
    if (this.start(ref.pid) !== ref.pidStart) return false;
    this.confirmed.add(key);
    return true;
  }

  stateOf(ref: DetachedRef): DetachedState {
    if (this.isOurs(ref)) return { state: 'running' };
    const code = readExitCode(ref.exitFile);
    if (code !== undefined) return { state: 'exited', code };
    return { state: 'lost', rebooted: this.rebootedSince(ref.startedAt) };
  }

  /** Whether the machine booted after `startedAt`. */
  rebootedSince(startedAt: number): boolean {
    const boot = this.boot();
    return boot !== undefined && boot > startedAt;
  }

  /**
   * SIGKILL the run's whole group. Never aimed at a pid that no longer matches
   * the record: a group signal at a reused pid once killed the test runner.
   */
  killGroup(ref: Pick<DetachedRef, 'pid' | 'pidStart'>, handle?: ChildProcess): void {
    const gone = handle
      ? handle.exitCode !== null || handle.signalCode !== null
      : !this.isOurs(ref, true);
    if (gone) return;
    try {
      process.kill(-ref.pid, 'SIGKILL');
    } catch {
      // Group already gone.
    }
  }

  /** Why a lost run was lost, for the report to its owner. */
  static cause(rebooted: boolean): string {
    if (!rebooted) return 'the host restarted';
    return process.platform === 'darwin' ? 'the Mac rebooted' : 'the machine rebooted';
  }
}
