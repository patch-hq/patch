// The PATH chats and tools run with: the one the user's own login shell builds.
//
// A service starts with a bare PATH, and a PATH frozen into its unit goes stale whenever
// the user installs something. So the host reads it itself: the last resolved value from
// disk at once, then a fresh read from the login shell in the background. The result is
// applied to `process.env.PATH`, which every later spawn inherits, so a refresh reaches the
// next process started without a restart.
//
// There is no guessed PATH. With nothing cached and the shell unreadable, the host says so
// and `refusal()` stops turns from starting, rather than run them on a PATH nobody chose.

import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { UserEnvState } from '@patch/wire';
import type { Logger } from 'pino';
import { writeFileAtomicSync } from './atomicWrite.js';
import { sameText } from './control/caller.js';
import { hostMark } from './localKey.js';

export const USER_ENV_TIMEOUT_MS = 15_000;
const START = '__PATCH_PATH_START__';
const END = '__PATCH_PATH_END__';

export function userEnvCachePath(patchHome: string): string {
  return join(patchHome, 'cache', 'user-env.json');
}

interface Cached {
  path: string;
  resolvedAt: number;
  shell: string;
  /** Says this host wrote it: any chat's agent can write the file, and the host runs what is on the PATH. */
  mark: string;
}

/** Ask the login shell for its PATH, as Terminal would build it (login and interactive). */
export function readShellPath(
  shell: string,
  env: NodeJS.ProcessEnv,
  timeoutMs = USER_ENV_TIMEOUT_MS,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      shell,
      ['-ilc', `echo ${START}; printenv PATH; echo ${END}`],
      {
        encoding: 'utf8',
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        env: { HOME: env['HOME'] ?? '', USER: env['USER'] ?? '', SHELL: shell, TERM: 'dumb' },
      },
      (err, stdout) => {
        if (err) {
          const e = err as NodeJS.ErrnoException & { killed?: boolean };
          return reject(
            new Error(
              e.killed
                ? `${shell} timed out after ${timeoutMs / 1000} s`
                : `${shell}: ${e.message}`,
            ),
          );
        }
        // An interactive shell may print a banner; only what sits between the markers counts.
        const found = new RegExp(`${START}\\r?\\n(.*?)\\r?\\n${END}`, 's')
          .exec(stdout)?.[1]
          ?.trim();
        if (!found) return reject(new Error(`${shell} did not print a PATH when asked for one`));
        resolve(found);
      },
    );
  });
}

export interface HostEnvOpts {
  patchHome: string;
  /** What the cache is marked with. */
  secret: Buffer;
  /** The environment whose PATH is set. */
  env: NodeJS.ProcessEnv;
  announce: () => void;
  logger: Logger;
  now?: () => number;
  /** Test hook: how the shell is asked. */
  readPath?: (shell: string) => Promise<string>;
}

export class HostEnv {
  private current: UserEnvState = { state: 'resolving' };
  private refreshing: Promise<void> | undefined;
  private lastResolvedAt: number | undefined;
  private readonly now: () => number;

  constructor(private readonly opts: HostEnvOpts) {
    this.now = opts.now ?? Date.now;
  }

  state(): UserEnvState {
    return this.current;
  }

  /** Why a turn can never start, or undefined when it may: the shell could not be read. A PATH still being read is waited for with `untilRead`. */
  refusal(): string | undefined {
    return this.current.state === 'unresolved'
      ? `couldn’t read your shell’s PATH: ${this.current.reason}`
      : undefined;
  }

  /** Resolves once the shell's PATH has been read or has failed to be. */
  async untilRead(): Promise<void> {
    while (this.current.state === 'resolving') await (this.refreshing ?? this.refresh());
  }

  /** Apply the last resolved PATH at once, then refresh it in the background. */
  start(): void {
    const cached = this.readCache();
    if (cached) {
      this.opts.env['PATH'] = cached.path;
      this.lastResolvedAt = cached.resolvedAt;
      this.current = { state: 'resolved', at: cached.resolvedAt };
    }
    void this.refresh();
  }

  /** Read the login shell's PATH now. One read at a time; a second caller joins it. */
  refresh(): Promise<void> {
    this.refreshing ??= this.read().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private async read(): Promise<void> {
    const { env, logger } = this.opts;
    const shell = env['SHELL'] || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
    try {
      const path = await (this.opts.readPath ?? ((s) => readShellPath(s, env)))(shell);
      const resolvedAt = this.now();
      env['PATH'] = path;
      this.lastResolvedAt = resolvedAt;
      this.current = { state: 'resolved', at: resolvedAt };
      writeFileAtomicSync(
        userEnvCachePath(this.opts.patchHome),
        `${JSON.stringify({ path, resolvedAt, shell, mark: this.markOf(path, resolvedAt) } satisfies Cached)}\n`,
      );
    } catch (err) {
      const reason = (err as Error).message;
      logger.error({ reason }, 'host env: could not read the login shell PATH');
      if (this.lastResolvedAt === undefined) this.current = { state: 'unresolved', reason };
    }
    this.opts.announce();
  }

  private markOf(path: string, resolvedAt: number): string {
    return hostMark(this.opts.secret, 'user-env', path, resolvedAt);
  }

  /** A damaged cache, or one this host did not write, is reported and treated as none: the shell read that follows replaces it. */
  private readCache(): Cached | undefined {
    const file = userEnvCachePath(this.opts.patchHome);
    if (!existsSync(file)) return undefined;
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<Cached>;
      if (typeof raw.path !== 'string' || raw.path === '' || typeof raw.resolvedAt !== 'number') {
        throw new Error('missing "path" or "resolvedAt"');
      }
      if (!sameText(String(raw.mark), this.markOf(raw.path, raw.resolvedAt))) {
        throw new Error('not written by this host');
      }
      return raw as Cached;
    } catch (err) {
      this.opts.logger.error({ err, file }, 'host env: the PATH cache cannot be used, ignoring it');
      return undefined;
    }
  }
}
