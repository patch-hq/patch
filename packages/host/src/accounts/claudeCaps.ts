import { bedrockCapResetsAt, bedrockSpentThisMonth, type SharedSecrets } from '@patch/wire';
import type { Outbox } from '../outbox.js';
import {
  BEDROCK_CAP_REACHED,
  bedrockCappedWith,
  pendingBedrockSpendUsd,
} from '../bedrockAccounts.js';
import type { AccountLedger } from './ledger.js';

type Bedrock = NonNullable<SharedSecrets['claude'][number]['bedrock']>;
type Held = { id: string; bedrock?: Bedrock };

/** A Bedrock account's cap, counting spend the server has not yet acknowledged (spec/10 § Spending caps). */
export class BedrockCaps {
  constructor(
    private readonly ledger: AccountLedger,
    private readonly pending: () => ReturnType<Outbox['pending']>,
  ) {}

  /** What the account may still spend this month. */
  remainingUsd(a: Held, now = Date.now()): number | undefined {
    if (a.bedrock === undefined) return undefined;
    return (
      a.bedrock.monthlyCapUsd -
      bedrockSpentThisMonth(a.bedrock, now) -
      pendingBedrockSpendUsd(this.pending(), a.id, now, a.bedrock.spendIds)
    );
  }

  /** Record each account at its cap in the ledger until the first of next month, and lift a raised or spent-then-acknowledged one. */
  sync(accounts: readonly Held[]): void {
    const now = Date.now();
    for (const a of accounts) {
      if (a.bedrock === undefined) continue;
      const capped = bedrockCappedWith(
        a.bedrock,
        pendingBedrockSpendUsd(this.pending(), a.id, now, a.bedrock.spendIds),
        now,
      );
      if (capped) {
        this.ledger.mark(a.id, {
          kind: 'cap',
          source: 'cap',
          reason: BEDROCK_CAP_REACHED,
          until: bedrockCapResetsAt(now),
        });
      } else if (this.ledger.get(a.id)?.source === 'cap') {
        this.ledger.clear(a.id);
      }
    }
  }
}
