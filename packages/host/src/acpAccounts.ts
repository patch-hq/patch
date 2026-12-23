// The ACP accounts this host was last sent, and what each agent said about them (spec/10 § Backend credentials).

import type { HeldCredentials, HostAccountEvent } from '@patch/wire';
import type { HeldAccount } from './accounts/accountChoice.js';
import type { AccountLedger } from './accounts/ledger.js';

type HeldAcpAccount = NonNullable<HeldCredentials['acp']>[number];

export class AcpAccounts {
  private accounts: HeldAcpAccount[] = [];
  /** When the agent last completed a turn on each account: the only sign of credit ACP gives. */
  private readonly worked = new Map<string, number>();

  constructor(
    private readonly ledger: AccountLedger,
    private readonly onChange: () => void,
  ) {
    ledger.onChange((ids) => {
      if (ids.some((id) => this.get(id) !== undefined)) onChange();
    });
  }

  /**
   * Take the accounts from a snapshot. An account given a new key is a new
   * chance: what was learned about the old key no longer holds.
   */
  apply(next: readonly HeldAcpAccount[]): boolean {
    const revs = new Map(this.accounts.map((a) => [a.id, a.rev]));
    const changed = JSON.stringify(next) !== JSON.stringify(this.accounts);
    this.accounts = [...next];
    for (const a of next) {
      const old = revs.get(a.id);
      if (old !== undefined && old !== a.rev) {
        this.ledger.clear(a.id);
        this.worked.delete(a.id);
      }
    }
    if (changed) this.onChange();
    return changed;
  }

  forAgent(agentId: string): HeldAcpAccount[] {
    return this.accounts.filter((a) => a.agentId === agentId);
  }

  get(accountId: string): HeldAcpAccount | undefined {
    return this.accounts.find((a) => a.id === accountId);
  }

  /** The accounts as the chooser sees them: `acp`, or `acp:<agent>` for one agent's. */
  held(scope: string): HeldAccount[] {
    const agentId = scope.split(':')[1];
    return this.accounts
      .filter((a) => agentId === undefined || a.agentId === agentId)
      .map((a) => ({
        id: a.id,
        label: a.label,
        connected: true,
        ...(a.auto !== undefined ? { auto: a.auto } : {}),
      }));
  }

  /** The agent refused this account as signed out, or its key as invalid: it waits for a new key. */
  markSignedOut(accountId: string, reason: string): void {
    this.ledger.mark(accountId, { kind: 'out', source: 'refusal', pool: 'signin', reason });
  }

  /** The agent completed a turn on this account: it has credit and a working key. */
  noteWorked(accountId: string): void {
    if (this.get(accountId) === undefined) return;
    this.worked.set(accountId, Date.now());
    this.ledger.worked(accountId, undefined);
    this.onChange();
  }

  /** This host's `host.account` for the ACP backend: facts for the server's account states. */
  report(hostId: string, backendId: string): HostAccountEvent {
    return {
      type: 'host.account',
      hostId,
      backendId,
      connected: this.accounts.length > 0,
      accounts: this.accounts.map((a) => {
        const entry = this.ledger.get(a.id);
        const worked = this.worked.get(a.id);
        return {
          id: a.id,
          label: a.label,
          connected: true,
          kind: 'apiKey' as const,
          ...(entry?.kind === 'out' ? { needsSignIn: true, error: entry.reason } : {}),
          ...(entry?.kind === 'limit'
            ? {
                refusal: {
                  kind: 'limit' as const,
                  ...(entry.until !== undefined ? { until: entry.until } : {}),
                  message: entry.reason,
                  at: entry.at,
                },
              }
            : {}),
          ...(worked !== undefined && entry === undefined ? { usage: { at: worked } } : {}),
        };
      }),
    };
  }
}
