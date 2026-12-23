// The `env` block of the account's shared Claude Code settings (spec/10 §
// Credentials on a host). It can hold secrets, so this host is not sent it and
// never writes it to `settings.json`: it is asked of the server as Patch starts
// a run that would have read it there, and handed to that run's environment.

import { z } from 'zod';
import { loadsUserSettings } from './providers/claude/env.js';
import type { SdkBackend, SdkRunOptions } from './sdkBackend.js';

const EnvBlock = z.record(z.string(), z.coerce.string());

export class ClaudeAccountEnv {
  private rev: string | undefined;
  private fetch: (() => Promise<string>) | undefined;

  /** What the latest snapshot says the account has, and how to ask for it. */
  set(rev: string | undefined, fetch: () => Promise<string>): void {
    this.rev = rev;
    this.fetch = fetch;
  }

  /** Whether there is anything to ask for. */
  get held(): boolean {
    return this.rev !== undefined;
  }

  async get(): Promise<Record<string, string>> {
    if (!this.fetch) throw new Error('The account’s Claude environment was never announced');
    return EnvBlock.parse(JSON.parse(await this.fetch()));
  }
}

/**
 * `backend`, with the account's environment on every run that loads the user's
 * settings. A run being reattached already has it: its process is running.
 */
export function withAccountEnv(backend: SdkBackend, account: ClaudeAccountEnv): SdkBackend {
  const wanted = (opts: SdkRunOptions): boolean =>
    account.held && opts.durableTurn?.attach === undefined && loadsUserSettings(opts);
  const filled = async (opts: SdkRunOptions): Promise<SdkRunOptions> => ({
    ...opts,
    accountEnv: await account.get(),
  });
  return {
    run: (opts) => {
      if (!wanted(opts)) return backend.run(opts);
      return (async function* () {
        yield* backend.run(await filled(opts));
      })();
    },
    openChatSession: async (opts) =>
      backend.openChatSession(wanted(opts) ? await filled(opts) : opts),
  };
}
