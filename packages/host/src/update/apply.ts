// Running a build's own installer, detached, and reading how it ended.
//
// The installer restarts the service, which kills the process that started it when that
// process is the host. So it runs in its OWN process group: launchd's bootout kills every
// process in the job's group. Its words go to a log file rather than a pipe, since the
// reader of the pipe is killed first.

import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { EXIT } from '../installer/exitCodes.js';
import { redactToken } from './fetch.js';
import type { Failure } from './policy.js';

/** How long the installer may run before it is killed and the attempt fails. */
export const INSTALLER_TIMEOUT_MS = 5 * 60_000;

export interface InstallerExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  /** What it printed this run. */
  output: string;
}

/** Run the installer to the end. Resolves with how it ended; rejects only when it could not be started. */
export function runInstaller(opts: {
  cmd: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  logPath: string;
  timeoutMs?: number;
  onSpawn: (pid: number) => void;
}): Promise<InstallerExit> {
  mkdirSync(dirname(opts.logPath), { recursive: true });
  const from = existsSync(opts.logPath) ? statSync(opts.logPath).size : 0;
  const fd = openSync(opts.logPath, 'a');
  return new Promise((resolve, reject) => {
    const child = spawn(opts.cmd, opts.args, {
      detached: true,
      stdio: ['ignore', fd, fd],
      env: opts.env,
    });
    let timedOut = false;
    // It leads its own process group, so killing the group takes its children too.
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }, opts.timeoutMs ?? INSTALLER_TIMEOUT_MS);
    child.on('spawn', () => child.pid !== undefined && opts.onSpawn(child.pid));
    child.on('error', (err) => {
      clearTimeout(timer);
      closeSync(fd);
      reject(err);
    });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      closeSync(fd);
      const output = readFileSync(opts.logPath).subarray(from).toString('utf8').trim();
      resolve({ code, signal, timedOut, output });
    });
  });
}

/** The installer's last complaint, in one line. */
function lastComplaint(output: string, token: string): string {
  const lines = redactToken(output, token)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const said = [...lines].reverse().find((l) => l.startsWith('patch install:'));
  return (said ?? lines.at(-1) ?? 'the installer printed nothing').replace(
    /^patch install:\s*/,
    '',
  );
}

/** An installer exit that was not a success, as the failure the update record keeps. */
export function failureOf(exit: InstallerExit, token: string): Failure {
  const message = exit.timedOut
    ? 'the installer did not finish in time'
    : lastComplaint(exit.output, token);
  if (exit.timedOut) return { code: 'timeout', message };
  switch (exit.code) {
    case EXIT.target:
      return { code: 'target', message };
    case EXIT.selfcheck:
      return { code: 'selfcheck', message };
    case EXIT.disk:
      return { code: 'disk', message };
    case EXIT.service:
    case EXIT.notRunning:
      return { code: 'service', message };
    default:
      return { code: 'installer', message };
  }
}
