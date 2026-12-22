// The one account choice every picker shows (spec/10 § Choosing an account): Automatic or one account, the
// options to pick from, and how the closed picker reads. Web and phone pickers, the job editors and the new-chat
// setup all draw from this; none builds its own list.

import { lockableAccounts, type LockableAccount } from './events.js';
import type { AccountUsageRow } from './limit-controls.js';
import { refusingRateLimitScope } from './usageWindows.js';

/** `id` null is Automatic. */
export interface AccountOption {
  id: string | null;
  label: string;
  /** `back Tue 04:12` while the account is limited. */
  detail?: string;
}

export interface AccountChoice {
  /** The pin in force: `pinnedId` when this model and host can run on it, else null. */
  pinned: string | null;
  /** The closed picker: the pinned account, or `Automatic · on Work` once a turn has run. */
  label: string;
  /** The account an Automatic chat is on or starts on; undefined when not known. */
  automaticOn: string | undefined;
  /** Automatic first, then each connected account in its order. */
  options: AccountOption[];
  /** Two or more accounts: a picker that is always shown is worth showing; with one account there is nothing to choose. */
  choosable: boolean;
}

export function accountChoice(input: {
  pinnedId: string | null | undefined;
  /** The account the latest turn ran on, or the one the host would start on. */
  ranOnId: string | null | undefined;
  model: string | null | undefined;
  hostId: string | null | undefined;
  secrets: Parameters<typeof lockableAccounts>[0];
  rows: readonly AccountUsageRow[];
  now: number;
  /** How a reset instant reads on this surface. */
  formatAt(at: number): string;
}): AccountChoice {
  const held: LockableAccount[] = lockableAccounts(input.secrets, input.model, input.hostId).filter(
    (a) => a.connected,
  );
  const labelOf = (id: string | null | undefined): string | undefined =>
    held.find((a) => a.id === id)?.label;
  const pinned = input.pinnedId && labelOf(input.pinnedId) !== undefined ? input.pinnedId : null;
  const automaticOn = labelOf(input.ranOnId);
  const backAt = (id: string): number | undefined => {
    const usage = input.rows.find((r) => r.accountId === id)?.usage;
    const scope = refusingRateLimitScope(usage, input.now);
    return scope === undefined ? undefined : usage?.[scope]?.resetsAt;
  };
  return {
    pinned,
    label:
      pinned !== null
        ? labelOf(pinned)!
        : automaticOn === undefined
          ? 'Automatic'
          : `Automatic · on ${automaticOn}`,
    automaticOn,
    choosable: held.length >= 2,
    options: [
      { id: null, label: 'Automatic' },
      ...held.map((a) => {
        const at = backAt(a.id);
        return {
          id: a.id,
          label: a.label,
          ...(at === undefined ? {} : { detail: `back ${input.formatAt(at)}` }),
        };
      }),
    ],
  };
}
