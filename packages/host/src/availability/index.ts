// Q1 — "can this model run right now?" — answered from three owners that each learn their own facts:
// accounts (the host's account ledger and chooser), provider reachability and host state. `canRun`
// only reads; `onChange` fires when any answer may have changed.
//
// The accounts owner here is a stand-in over `accounts/accountChoice.ts` and the ledger, until the
// availability layer proper lands on top of them. The runner depends only on the shapes below.

import { isEndpointModel, type TurnLimit } from '@patch/wire';
import { waitText } from '../accounts/accountChoice.js';
import type { AccountState } from '../accounts/accountState.js';
import { isAccountExhausted, recordRefusal, type RefusalFacts } from '../accounts/refusal.js';
import { harnessTraitsForModel } from '../harnesses.js';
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
  /** What readings add to a limit wait, read when the wait is shown: utilisation and routing. */
  limitDetail(model: string | undefined, accountId: string | undefined): Partial<TurnLimit>;
  onChange(listener: () => void): () => void;
  readonly accounts: AccountAvailability;
  readonly reachability: ProviderReachability;
}

/** What the runner tells the accounts owner, and the one place a refusal is recorded. */
export class AccountAvailability {
  readonly #rejected = new Map<string, string>();
  readonly #listeners = new Set<() => void>();

  constructor(
    private readonly state: AccountState,
    private readonly adapters: ProviderAdapters,
    private readonly service: Pick<AccountService, 'limitInfo' | 'routing'>,
  ) {
    state.ledger.onChange(() => this.#fire());
    state.ledger.onLift(() => this.#fire());
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #fire(): void {
    for (const l of [...this.#listeners]) l();
  }

  /** The turn was refused on this account: false when the ledger already knew. */
  noteRefusal(
    account: { id: string },
    model: string | undefined,
    refusal: { limit?: RefusalFacts | undefined; message: string },
  ): boolean {
    const provider = adapterForModel(this.adapters, model);
    const recorded = recordRefusal(
      this.state.ledger,
      account.id,
      refusal.message,
      refusal.limit,
      provider.unstatedResetHoldMs,
    );
    if (recorded) provider.refused?.(account.id);
    return recorded;
  }

  /** The credential was refused: the account waits for a sign-in. */
  noteCredentialRejected(account: { id: string }, message: string): void {
    this.#rejected.set(account.id, message);
    this.#fire();
  }

  noteSignedIn(accountId: string): void {
    if (this.#rejected.delete(accountId)) this.#fire();
  }

  /** A turn completed on the account: what stopped it there is lifted, a spending cap aside. */
  noteWorked(account: { id: string }): void {
    this.noteSignedIn(account.id);
    if (this.state.ledger.get(account.id)?.kind !== 'cap') this.state.ledger.clear(account.id);
  }

  /** A person asked to try again: one real attempt is allowed, and a refusal marks it afresh. */
  forgetMarks(accountIds: readonly string[]): void {
    for (const id of accountIds) {
      this.#rejected.delete(id);
      if (this.state.ledger.get(id)?.kind !== 'cap') this.state.ledger.clear(id);
    }
  }

  limitDetail(model: string | undefined, accountId: string | undefined): Partial<TurnLimit> {
    const info = this.service.limitInfo(accountId);
    const routing = this.service.routing(model);
    return {
      ...(info?.utilization !== undefined ? { utilization: info.utilization } : {}),
      ...(info?.scope !== undefined ? { scope: info.scope } : {}),
      ...(info?.overageBlocked !== undefined ? { overageBlocked: info.overageBlocked } : {}),
      ...(routing !== undefined ? { routing } : {}),
    };
  }

  /** Which account a request would run on now, or why none can. */
  answer(req: RunRequest): RunAnswer {
    if (isEndpointModel(req.model)) return { kind: 'go', accountId: undefined };
    const scope = adapterForModel(this.adapters, req.model).accountScope(req.model);
    const held = this.state.directory.held(scope);
    if (held.length === 0) return { kind: 'go', accountId: undefined };
    const usable =
      req.pinnedAccountId !== undefined
        ? held.filter((a) => a.id === req.pinnedAccountId)
        : held.filter((a) => a.auto !== false);
    const rejected = usable.filter((a) => this.#rejected.has(a.id));
    if (usable.length > 0 && rejected.length === usable.length) {
      const first = rejected[0]!;
      return {
        kind: 'wait',
        reason: {
          kind: 'signedOut',
          backend: scope,
          text: this.#rejected.get(first.id)!,
          accountId: first.id,
        },
      };
    }
    const choice = this.state.chooser.choose({
      scope,
      pin: req.pinnedAccountId,
      sessionAccount: req.preferredAccountId,
      accepts: (a) => !this.#rejected.has(a.id),
    });
    if ('account' in choice) return { kind: 'go', accountId: choice.account.id };
    if ('waitingOn' in choice) {
      const w = choice.waitingOn;
      const text = waitText(w);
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
            scope: 'unknown',
            ...(w.resetsAt !== undefined ? { resetsAt: w.resetsAt } : {}),
            message: text,
          },
        },
        ...(w.resetsAt !== undefined ? { until: w.resetsAt } : {}),
      };
    }
    const { kind, reason } = choice.refused;
    if (kind === 'absent') {
      return { kind: 'never', error: { code: 'account_not_found', message: reason } };
    }
    return { kind: 'wait', reason: { kind: 'signedOut', backend: scope, text: reason } };
  }
}

export function createAvailability(o: {
  accounts: AccountAvailability;
  reachability: ProviderReachability;
  host: HostAvailability;
  adapters: ProviderAdapters;
}): Availability {
  return {
    accounts: o.accounts,
    reachability: o.reachability,
    credentialFor: (req, accountId) =>
      adapterForModel(o.adapters, req.model).resolveCredential(req.model, {
        chatId: req.chatId,
        ...(accountId !== undefined ? { preferredAccountId: accountId } : {}),
        ...(req.preferredAccountId !== undefined
          ? { sessionAccountId: req.preferredAccountId }
          : {}),
      }),
    limitDetail: (model, accountId) => o.accounts.limitDetail(model, accountId),
    async canRun(req) {
      const host = await o.host.answer(req.folder);
      if (host) return host;
      const origin = harnessTraitsForModel(req.model).apiOrigin;
      const reach = o.reachability.answer(origin);
      if (reach) return reach;
      return o.accounts.answer(req);
    },
    onChange(listener) {
      const offs = [
        o.accounts.onChange(listener),
        o.reachability.onChange(listener),
        o.host.onChange(listener),
      ];
      return () => offs.forEach((off) => off());
    },
  };
}
