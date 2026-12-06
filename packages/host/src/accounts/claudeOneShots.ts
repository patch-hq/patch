// The gates every one-shot AI call goes through (spec/10 § Choosing an account),
// over the Claude accounts. Only an account-exhausted failure moves a one-shot
// to the next key (`claudeOneShot.ts`).

import type { Logger } from 'pino';
import { BACKGROUND_ACCOUNT_AUTO, type SharedSettings } from '@patch/wire';
import type { RunOnAccountWithCredit } from '../accountFailover.js';
import { runClaudeOneShot } from '../claudeOneShot.js';
import type { ClaudeAccounts } from './claudeAccounts.js';

export interface ClaudeOneShots {
  /** Any account, in order, skipping spent ones; `subscriptionOnly` skips accounts that bill dollars. */
  runOnAccountWithCredit: RunOnAccountWithCredit;
  /** Titles and status summaries: on the shared `backgroundAccount`, or as any one-shot when it is `auto`. */
  runOnBackgroundAccount: RunOnAccountWithCredit;
  /**
   * For calls that spend no credit, such as the model catalogue: every
   * credentialed account is tried in stored order with sidelining ignored, so a
   * usage limit cannot empty the model picker. A failure moves to the next
   * account; if none answers the last error is thrown. Null when no account
   * holds a usable credential.
   */
  runOnAnyAccount: RunOnAccountWithCredit;
}

export function createClaudeOneShots(
  claude: ClaudeAccounts,
  backgroundAccount: () => SharedSettings['backgroundAccount'],
  logger: Logger,
): ClaudeOneShots {
  const deps = claude.oneShotDeps();
  return {
    runOnAccountWithCredit: (label, run, o) =>
      runClaudeOneShot(deps, label, run, undefined, o?.subscriptionOnly === true),
    runOnBackgroundAccount: (label, run) => {
      const account = backgroundAccount();
      return runClaudeOneShot(
        deps,
        label,
        run,
        account === BACKGROUND_ACCOUNT_AUTO ? undefined : account,
      );
    },
    runOnAnyAccount: async <T>(
      label: string,
      run: (accessToken: string) => Promise<T>,
    ): Promise<T | null> => {
      const stored = deps.accounts();
      const ids: Array<string | undefined> =
        stored && stored.length > 0
          ? stored.filter((a) => a.credential !== null).map((a) => a.id)
          : [undefined];
      let lastError: unknown;
      for (const accountId of ids) {
        const resolved = await claude.resolveOAuth(accountId);
        if (!resolved.ok) {
          logger.warn(
            { label, accountId, reason: resolved.reason },
            'ai call: no usable credential',
          );
          continue;
        }
        try {
          return await run(resolved.accessToken);
        } catch (err) {
          lastError = err;
          logger.warn({ label, accountId, err }, 'ungated call failed on this account');
        }
      }
      if (lastError !== undefined) throw lastError;
      return null;
    },
  };
}
