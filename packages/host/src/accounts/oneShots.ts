import type { Logger } from 'pino';
import { isAnthropicApiKey } from '@patch/wire';
import { BACKGROUND_ACCOUNT_AUTO, refusingRateLimitScope, type SharedSettings } from '@patch/wire';
import type { BedrockRun } from '../providers/claude/env.js';
import type { LimitFacts } from '../providers/claude/limits.js';
import type { HeldAccount } from './accountChoice.js';
import type { AccountState } from './accountState.js';
import type { ClaudeAccounts } from './claudeAccounts.js';
import { CredentialUnanswered } from '../credentialBroker.js';
import { isAccountExhausted, recordRefusal } from './refusal.js';

/**
 * Run one AI call on whichever account still has credit. `run` throws to
 * report failure; only a failure that says THIS ACCOUNT is out of credit moves
 * the call to the next account. Resolves to `null` when no account could
 * complete it, so the caller leaves what it would have set unchanged. On a
 * Bedrock account `accessToken` is `''` and `bedrock` names the profile.
 */
export type RunOnAccountWithCredit = <T>(
  label: string,
  run: (accessToken: string, bedrock?: BedrockRun) => Promise<T>,
  /** `subscriptionOnly`: skip Bedrock and API-key accounts (they bill dollars); null if none is left. */
  opts?: { subscriptionOnly?: boolean },
) => Promise<T | null>;

export interface OneShots {
  /** Any account in the order. */
  runOnAccountWithCredit: RunOnAccountWithCredit;
  /** Titles and status summaries: on the shared `backgroundAccount`, or as any one-shot when it is `auto`. */
  runOnBackgroundAccount: RunOnAccountWithCredit;
  /** For calls that spend no credit: every credentialed account in turn; null when none holds a credential. */
  runOnAnyAccount: RunOnAccountWithCredit;
}

export function createOneShots(o: {
  claude: ClaudeAccounts;
  state: AccountState;
  backgroundAccount: () => SharedSettings['backgroundAccount'];
  logger: Logger;
}): OneShots {
  const { claude, logger } = o;

  async function onChosenAccount<T>(
    label: string,
    run: Parameters<RunOnAccountWithCredit>[1],
    pin: string | undefined,
    subscriptionOnly: boolean,
  ): Promise<T | null> {
    if (!claude.hasAccounts) {
      if (pin !== undefined) return null;
      const resolved = await claude.resolveOAuth();
      if (!resolved.ok) {
        logger.warn({ label, reason: resolved.reason }, 'ai call: OAuth unavailable');
        return null;
      }
      if (subscriptionOnly && isAnthropicApiKey(resolved.accessToken)) return null;
      return (await run(resolved.accessToken)) as T;
    }
    if (pin !== undefined && !claude.held().some((a) => a.id === pin)) {
      logger.warn({ label, account: pin }, 'ai call: the named account is not held here');
      return null;
    }
    const tried = new Set<string>();
    const accepts = (a: HeldAccount) => !tried.has(a.id) && !(subscriptionOnly && a.billsDollars);
    for (;;) {
      const choice = o.state.chooser.choose({ scope: 'claude', pin, accepts });
      if (!('account' in choice)) {
        logger.warn({ label, choice }, 'ai call: no account to run on');
        return null;
      }
      const { id } = choice.account;
      tried.add(id);
      const credential = await claude.credentialOf(choice.account, {
        purpose: label.slice(0, 80),
      });
      // The server not answering says nothing of this account, and no other is any likelier to be answered.
      if (!credential.ok && credential.unanswered)
        throw new CredentialUnanswered(credential.reason);
      if (!credential.ok) {
        logger.warn(
          { label, accountId: id, reason: credential.reason },
          'ai call: no usable credential',
        );
        continue;
      }
      try {
        return (await run(credential.accessToken, credential.bedrock)) as T;
      } catch (err) {
        const limit = (err as { limit?: LimitFacts }).limit;
        const probeBlocked =
          credential.bedrock === undefined &&
          refusingRateLimitScope(claude.usage.get(id)?.reading.windows) !== undefined;
        if (!isAccountExhausted(limit, { probeBlocked })) {
          logger.warn({ label, accountId: id, err }, 'ai call: failed');
          throw err;
        }
        recordRefusal(o.state.ledger, id, err instanceof Error ? err.message : String(err), limit);
        logger.info({ label, accountId: id }, 'ai call: account out of credit, trying the next');
      }
    }
  }

  return {
    runOnAccountWithCredit: (label, run, opts) =>
      onChosenAccount(label, run, undefined, opts?.subscriptionOnly === true),
    runOnBackgroundAccount: (label, run) => {
      const account = o.backgroundAccount();
      return onChosenAccount(
        label,
        run,
        account === BACKGROUND_ACCOUNT_AUTO ? undefined : account,
        false,
      );
    },
    runOnAnyAccount: async <T>(
      label: string,
      run: (accessToken: string) => Promise<T>,
    ): Promise<T | null> => {
      const ids = claude.hasAccounts ? claude.credentialedIds() : [undefined];
      let lastError: unknown;
      for (const accountId of ids) {
        const resolved = await claude.resolveOAuth(accountId, { purpose: 'models' });
        if (!resolved.ok && resolved.unanswered) throw new CredentialUnanswered(resolved.reason);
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
          logger.warn({ label, accountId, err }, 'call failed on this account');
        }
      }
      if (lastError !== undefined) throw lastError;
      return null;
    },
  };
}
