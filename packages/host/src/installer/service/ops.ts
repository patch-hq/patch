// What every service manager implementation shares: the types, the one place a
// service-manager command is run and logged, and reading the host's own log.
//
// A step is either `must` (it has to work; failing is logged FAILED and thrown) or a
// `probe` (asking a question whose answer may be no: is the job loaded, can sudo run
// without a password). A probe's result is logged but never as a failure.
//
// NO FALLBACK: if the service manager refuses the registration we report what
// it said and stop. We never "just run it" in the background instead — that is
// exactly the thing that runs once and is gone at the next reboot.

import { execFile } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { installerLog } from '../runLog.js';

const execFileAsync = promisify(execFile);

export type ServiceManager = 'launchd' | 'systemd';

/** The one service label / unit name a host's patch host is known by. */
export const SERVICE_LABEL = 'io.github.patch-hq.host';
export const SYSTEMD_UNIT = 'patch-host.service';

/** Where a service lives: enough to find, restart and inspect it. */
export interface ServiceTarget {
  /** The user's HOME — where the unit and the logs go. */
  home: string;
  /** Numeric uid, for launchd's per-user domain. */
  uid: number;
}

export interface ServiceDefinition extends ServiceTarget {
  /** Absolute path of the pinned Node runtime in the install. */
  nodePath: string;
  /** Absolute path of the bundled host program. */
  programPath: string;
  /** Environment the service runs with. */
  env: Record<string, string>;
  /**
   * Credentials the service runs with. systemd reads them from a 0600
   * EnvironmentFile so they are not written into the unit; launchd has no
   * equivalent, so there they join `env` in the plist.
   */
  secretEnv?: Record<string, string>;
}

/**
 * What the service manager says about the registered job RIGHT NOW.
 *
 * `pid` is what makes a crash loop visible: a unit that is "running" at two
 * instants under two different pids has died and been restarted in between,
 * which is exactly the state an installer must never report as success.
 */
export interface ServiceRunState {
  running: boolean;
  pid?: number;
  /** The service manager's own words — printed verbatim when it is not up. */
  detail: string;
}

export interface ServiceOps {
  /** Write the unit and register it with the service manager. Does not start. A job already registered with this definition is left as it is. */
  register(def: ServiceDefinition): Promise<{ unitPath: string; notes: string[] }>;
  /** Restart the host process (start it if it is down). */
  start(target: ServiceTarget): Promise<void>;
  /** Human-readable status, straight from the service manager. */
  status(target: ServiceTarget): Promise<string>;
  /** Is the job actually up, and under which pid (spec/11 § Deploy guide: verify, don't trust exit 0). */
  runState(target: ServiceTarget): Promise<ServiceRunState>;
}

export class ServiceRegistrationError extends Error {
  constructor(
    readonly command: string,
    readonly detail: string,
  ) {
    super(
      `could not register the service with ${command}: ${detail}\n` +
        'Nothing was started. A host that is not under the service manager would ' +
        'run once and be gone at the next reboot, so the install stops here.',
    );
    this.name = 'ServiceRegistrationError';
  }
}

export function detail(err: unknown): string {
  const e = err as { stderr?: string; message?: string };
  const text = (e.stderr ?? '').trim();
  return text.length > 0 ? text : (e.message ?? String(err));
}

/** Run a step that has to work. Its result is logged, and a failure is logged FAILED and thrown. */
export async function must(
  file: string,
  args: string[],
): Promise<{ stdout: string; stderr: string }> {
  const cmd = `${file} ${args.join(' ')}`;
  try {
    const res = await execFileAsync(file, args, { encoding: 'utf8' });
    installerLog(`ok: ${cmd}`);
    return res;
  } catch (err) {
    const e = err as { code?: unknown };
    installerLog(`FAILED (${String(e.code)}): ${cmd} — ${detail(err)}`);
    throw err;
  }
}

export type Probed =
  | { ok: true; stdout: string; stderr: string }
  | { ok: false; error: unknown; stdout: string };

/** Ask a question whose answer may be no. The answer is logged, a no is not a failure. */
export async function probe(file: string, args: string[]): Promise<Probed> {
  const cmd = `${file} ${args.join(' ')}`;
  try {
    const res = await execFileAsync(file, args, { encoding: 'utf8' });
    installerLog(`probe yes: ${cmd}`);
    return { ok: true, ...res };
  } catch (err) {
    installerLog(`probe no: ${cmd} — ${detail(err)}`);
    return { ok: false, error: err, stdout: (err as { stdout?: string }).stdout ?? '' };
  }
}

const hostLogPath = (home: string): string => join(home, '.patch', 'logs', 'daemon.log');

/** Bytes in the host log now: the mark to pass as `sinceByte` to read only what a new start wrote. */
export function hostLogSize(home: string): number {
  const path = hostLogPath(home);
  return existsSync(path) ? statSync(path).size : 0;
}

/**
 * The host's own last words, for an installer that has to explain why the
 * service it just started is not running. Without this the user is told "it
 * failed" and has to go and find the log themselves.
 */
export function hostLogTail(home: string, lines = 20, sinceByte = 0): string {
  const path = hostLogPath(home);
  if (!existsSync(path)) return `(no host log at ${path})`;
  const text = readFileSync(path).subarray(sinceByte).toString('utf8').trimEnd();
  if (text.length === 0) return `(${path} is empty)`;
  return text.split('\n').slice(-lines).join('\n');
}
