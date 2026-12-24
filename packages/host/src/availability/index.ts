// Q1 — "can this model run right now?" — answered from three owners that each learn their own facts:
// accounts (the ledger, through the chooser), provider reachability (failures and answers) and the host
// (wake, folder). `canRun` only reads; `onChange` fires when any answer may have changed.

import { harnessTraitsForModel } from '../harnesses.js';
import { isEndpointModel } from '@patch/wire';
import {
  waitText,
  type AccountChooser,
  type AccountDirectory,
  type Wait,
} from '../accounts/accountChoice.js';
import type { AccountLedger } from '../accounts/ledger.js';
import { isAccountExhausted, recordRefusal, type RefusalFacts } from '../accounts/refusal.js';
import {
  adapterForModel,
  type AccountService,
  type CredentialResult,
  type ProviderAdapters,
} from '../providerAdapters.js';
import type { HostAvailability } from './hostState.js';
import type { ProviderReachability } from './reachability.js';
import type { RunAnswer, RunRequest } from './types.js';

export { HostAvailability } from './hostState.js';
export { ProviderReachability, passingCause } from './reachability.js';
export { isAccountExhausted };
export type { RunAnswer, RunRequest, WaitReason } from './types.js';

export interface Availability {
  canRun(req: RunRequest): Promise<RunAnswer>;
  /** The credential a turn starts under on the account `canRun` answered `go` with. */
  credentialFor(req: RunRequest, accountId: string | undefined): Promise<CredentialResult>;
  onChange(listener: () => void): () => void;
  /** A turn was refused on this account: the one place that is recorded. False when it was already known. */
  noteRefusal(
    accountId: string,
    model: string | undefined,
    refusal: { limit?: RefusalFacts | undefined; message: string },
  ): boolean;
  /** The account's credential was refused: it takes no turn until a sign-in clears the mark. */
  noteSignedOut(accountId: string, reason: string): void;
  /** A turn completed on this account and model: whatever stopped them there is lifted. */
  worked(accountId: string, model: string | undefined): void;
  /** A person asked to try again: one real attempt is allowed, and a refusal marks it afresh. */
  forgetMarks(accountIds: readonly string[]): void;
  readonly reachability: ProviderReachability;
}

export function createAvailability(o: {
  chooser: AccountChooser;
  directory: Pick<AccountDirectory, 'held'>;
  ledger: AccountLedger;
  adapters: ProviderAdapters;
  accounts: Pick<AccountService, 'limitInfo' | 'routing'>;
  reachability: ProviderReachability;
  host: HostAvailability;
}): Availability {
  const adapter = (model: string | undefined) => adapterForModel(o.adapters, model);

  /** What a chat waiting on credit is shown: the account, its window and reset, the provider's words. */
  const limitWait = (w: Wait, model: string | undefined): RunAnswer => {
    const info = o.accounts.limitInfo(w.accountId);
    const routing = o.accounts.routing(model);
    const text = waitText(w);
    const refused = o.ledger.blocking(w.accountId, model);
    return {
      kind: 'wait',
      reason: {
        kind: 'limit',
        text,
        needsPerson: w.kind === 'out',
        capped: w.kind === 'cap',
        limit: {
          accountId: w.accountId,
          accountLabel: w.label,
          scope: w.kind === 'cap' ? 'monthly_spending_cap' : (info?.scope ?? 'unknown'),
          ...(info?.utilization !== undefined ? { utilization: info.utilization } : {}),
          ...(w.resetsAt !== undefined ? { resetsAt: w.resetsAt } : {}),
          ...(info?.overageBlocked ? { overageBlocked: true } : {}),
          ...(info?.overageReason !== undefined ? { overageReason: info.overageReason } : {}),
          ...(routing !== undefined ? { routing } : {}),
          message: refused?.source === 'refusal' ? refused.reason : text,
        },
      },
      ...(w.resetsAt !== undefined ? { until: w.resetsAt } : {}),
    };
  };

  return {
    reachability: o.reachability,
    noteRefusal(accountId, model, refusal) {
      const provider = adapter(model);
      const recorded = recordRefusal(
        o.ledger,
        accountId,
        refusal.message,
        refusal.limit,
        provider.unstatedResetHoldMs,
        model,
      );
      if (recorded) provider.refused?.(accountId);
      return recorded;
    },
    noteSignedOut: (accountId, reason) =>
      void o.ledger.mark(accountId, { kind: 'out', source: 'refusal', pool: 'signin', reason }),
    worked: (accountId, model) => void o.ledger.worked(accountId, model),
    forgetMarks: (accountIds) => void o.ledger.forgetMarks(accountIds),
    credentialFor: (req, accountId) =>
      adapter(req.model).resolveCredential(req.model, {
        chatId: req.chatId,
        ...(accountId !== undefined ? { chosenAccountId: accountId } : {}),
      }),
    async canRun(req) {
      const host = await o.host.answer(req.folder);
      if (host) return host;
      const reach = o.reachability.answer(harnessTraitsForModel(req.model).apiOrigin);
      if (reach) return reach;
      if (isEndpointModel(req.model)) return { kind: 'go', accountId: undefined };
      const provider = adapter(req.model);
      const scope = provider.accountScope(req.model);
      if (o.directory.held(scope).length === 0) {
        const text = provider.noAccounts?.(req.model);
        return text === undefined
          ? { kind: 'go', accountId: undefined }
          : { kind: 'wait', reason: { kind: 'signedOut', backend: scope, text } };
      }
      const choice = o.chooser.choose({
        scope,
        model: req.model,
        pin: req.pinnedAccountId,
        sessionAccount: req.preferredAccountId,
      });
      if ('account' in choice) {
        // Only a credential the server hands over waits on the server: a live process, a Bedrock profile and the rest do not.
        const silent = choice.account.server
          ? o.reachability.answer(o.reachability.server)
          : undefined;
        return silent ?? { kind: 'go', accountId: choice.account.id };
      }
      if ('waitingOn' in choice) {
        const held = o.ledger.blocking(choice.waitingOn.accountId, req.model);
        return held?.pool === 'signin'
          ? { kind: 'wait', reason: { kind: 'signedOut', backend: scope, text: held.reason } }
          : limitWait(choice.waitingOn, req.model);
      }
      const { kind, reason } = choice.refused;
      if (kind === 'absent')
        return { kind: 'never', error: { code: 'account_not_found', message: reason } };
      return {
        kind: 'wait',
        reason: { kind: 'signedOut', backend: scope, text: reason },
      };
    },
    onChange(listener) {
      const offs = [
        o.reachability.onChange(listener),
        o.host.onChange(listener),
        o.ledger.onChange(listener),
      ];
      return () => offs.forEach((off) => off());
    },
  };
}
