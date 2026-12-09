// Keeps macOS awake while a turn is in flight. A sleeping Mac suspends the
// host mid-request and the Claude Code call dies with "your computer went to
// sleep mid-response". One shared `caffeinate` child covers every concurrent
// turn: `-i` blocks idle sleep, `-s` blocks system sleep on AC, and `-w <pid>`
// makes it exit by itself if the host dies without releasing.

import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import type { Logger } from 'pino';

export interface SleepGuard {
  /** Hold the host awake. Returns a release function; calling it twice is a no-op. */
  acquire(): () => void;
  /**
   * Hold system sleep off for the daemon's whole life (`caffeinate -s`, which
   * only bites on AC power), so a plugged-in Mac stays reachable over
   * Tailscale between turns. Idempotent; `-w` ends it when the daemon dies.
   */
  holdWhilePluggedIn(): void;
  /** Let go of the hold `holdWhilePluggedIn` took. Idempotent; turns still hold via `acquire`. */
  releasePluggedInHold(): void;
}

export interface SleepGuardOptions {
  logger: Logger;
  platform?: NodeJS.Platform;
  pid?: number;
  spawn?: (cmd: string, args: string[]) => Pick<ChildProcess, 'kill' | 'on'>;
}

export function createSleepGuard(opts: SleepGuardOptions): SleepGuard {
  const platform = opts.platform ?? process.platform;
  // Only macOS sleeps out from under a running process in this way.
  if (platform !== 'darwin')
    return {
      acquire: () => () => undefined,
      holdWhilePluggedIn: () => undefined,
      releasePluggedInHold: () => undefined,
    };
  const spawn = opts.spawn ?? ((cmd, args) => nodeSpawn(cmd, args, { stdio: 'ignore' }));
  const pid = opts.pid ?? process.pid;
  let holders = 0;
  let child: Pick<ChildProcess, 'kill' | 'on'> | null = null;
  let lifeHold: Pick<ChildProcess, 'kill' | 'on'> | null = null;

  return {
    holdWhilePluggedIn() {
      if (lifeHold !== null) return;
      const c = spawn('/usr/bin/caffeinate', ['-s', '-w', String(pid)]);
      c.on('error', (err) => {
        opts.logger.error(
          { err },
          'sleep guard: lifetime caffeinate failed — the Mac may sleep on AC',
        );
        if (lifeHold === c) lifeHold = null;
      });
      c.on('exit', () => {
        // A release we asked for clears lifeHold first, so only a surprise lands here.
        if (lifeHold !== c) return;
        opts.logger.error('sleep guard: lifetime caffeinate exited — the Mac may sleep on AC');
        lifeHold = null;
      });
      lifeHold = c;
    },
    releasePluggedInHold() {
      if (lifeHold === null) return;
      const c = lifeHold;
      lifeHold = null;
      c.kill();
    },
    acquire() {
      holders += 1;
      if (child === null) {
        const c = spawn('/usr/bin/caffeinate', ['-i', '-s', '-w', String(pid)]);
        c.on('error', (err) => {
          opts.logger.error({ err }, 'sleep guard: caffeinate failed — the Mac may sleep mid-turn');
          if (child === c) child = null;
        });
        c.on('exit', () => {
          if (child === c) child = null;
        });
        child = c;
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holders -= 1;
        if (holders === 0 && child !== null) {
          const c = child;
          child = null;
          c.kill();
        }
      };
    },
  };
}

/**
 * Keep the Mac awake for as long as process `pid` lives, from a process that is
 * NOT the host. The host's own `caffeinate -w <host pid>` dies with it, so on a
 * self-update restart (bootout, then bootstrap) a lid-closed Mac slept in the
 * gap and the new host never connected in time. The installer calls this with
 * its own pid: it outlives the host swap, and `-w` ends the hold when it exits.
 */
export function holdAwakeWhile(
  pid: number,
  opts: {
    logger?: Pick<Logger, 'error'>;
    platform?: NodeJS.Platform;
    spawn?: (cmd: string, args: string[]) => Pick<ChildProcess, 'on' | 'unref'>;
  } = {},
): void {
  if ((opts.platform ?? process.platform) !== 'darwin') return;
  const spawn = opts.spawn ?? ((cmd, args) => nodeSpawn(cmd, args, { stdio: 'ignore' }));
  const c = spawn('/usr/bin/caffeinate', ['-i', '-s', '-w', String(pid)]);
  c.on('error', (err) => {
    opts.logger?.error(
      { err },
      'sleep hold: caffeinate failed — the Mac may sleep during the update',
    );
  });
  c.unref();
}
