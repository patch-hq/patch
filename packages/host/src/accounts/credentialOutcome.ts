import type { ChatErrorCode } from '@patch/wire';
import type { CredentialResult } from '../providerAdapters.js';
import { waitText, type Choice, type HeldAccount } from './accountChoice.js';

/**
 * A turn's credential from the chooser's answer: the provider supplies the
 * credential of the account chosen; a wait or a refusal says why nothing runs.
 */
export async function credentialOutcome(
  choice: Choice,
  credentialOf: (account: HeldAccount) => Promise<CredentialResult>,
  signedOutCode?: ChatErrorCode,
): Promise<CredentialResult> {
  if ('account' in choice) return credentialOf(choice.account);
  if ('waitingOn' in choice) {
    const w = choice.waitingOn;
    return {
      ok: false,
      reason: waitText(w),
      limit: {
        accountId: w.accountId,
        ...(w.resetsAt !== undefined
          ? { resetsAt: w.resetsAt }
          : { kind: w.kind === 'out' ? 'out' : 'limit' }),
        ...(w.kind === 'cap' ? { rateLimitType: 'monthly_spending_cap' } : {}),
      },
    };
  }
  const { kind, reason } = choice.refused;
  const code = kind === 'absent' ? 'account_not_found' : signedOutCode;
  return { ok: false, reason, ...(code !== undefined ? { code } : {}) };
}
