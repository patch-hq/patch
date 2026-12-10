// One provider's card on Settings → Providers: its accounts, ranked when there
// is more than one to choose between, how they are picked, and the button that
// adds another (spec/10 § Choosing an account). The account list is shared
// settings (spec/01 § Settings): every change is a server write and the card
// settles on its answer.

import type { JSX, ReactNode } from 'react';
import { useState } from 'react';
import type { AccountStrategy } from '@patch/wire';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { AccountRow } from './AccountRow.js';
import { AddAccount } from './AddAccount.js';
import { RankedList } from './RankedList.js';
import { Group, Note, Pills, Row } from './ui.js';
import type { ProviderEntry, SharedRow } from './providers.js';

const STRATEGIES: readonly AccountStrategy[] = [
  'priority',
  'round-robin',
  'soonest-reset',
  'least-used',
];
const STRATEGY_LABELS: Record<AccountStrategy, string> = {
  priority: 'Priority',
  'round-robin': 'Round robin',
  'soonest-reset': 'Soonest reset',
  'least-used': 'Least used',
};
/** What each strategy does, in one sentence, shown on hover (spec/10 § Backend credentials). */
const STRATEGY_TITLES: Record<AccountStrategy, string> = {
  priority: 'The first account here that still has allowance',
  'round-robin': 'Each turn takes the next account along, spent evenly',
  'soonest-reset': 'The account whose weekly limit resets soonest',
  'least-used': 'The account with the most allowance left right now',
};

export function ProviderCard({ entry }: { entry: ProviderEntry }): JSX.Element {
  const loaded = usePreferencesStore((s) => s.loaded);
  // The form an add or an edit opened, drawn in the card under the list.
  const [form, setForm] = useState<ReactNode>(null);
  const { accounts, ops, key, name } = entry;
  // An order only means something between accounts; one out of it is still
  // shown so it can be put back, or it would never be chosen.
  const ordered = accounts.length > 1 || accounts.some((a) => a.auto === false);
  const inOrder = (a: SharedRow): boolean => a.auto !== false;
  const edit = (row: SharedRow): void => setForm(entry.caps.editForm?.(row, () => setForm(null)));

  const entryRow = (row: SharedRow, handle: ReactNode, rank: number | null): JSX.Element => (
    <AccountRow
      entry={entry}
      row={row}
      handle={handle}
      rank={rank}
      onEdit={() => edit(row)}
      auto={
        ordered ? (
          <input
            type="checkbox"
            className="acct-auto"
            aria-label="Switch to automatically"
            title="Switch to automatically"
            checked={inOrder(row)}
            data-testid={`account-auto-${key}-${row.id}`}
            onChange={(e) => void ops.update(row.id, { auto: e.target.checked })}
          />
        ) : null
      }
    />
  );

  return (
    <Group
      label={name}
      testid={`settings-provider-${key}`}
      after={
        form === null ? <AddAccount providerKey={key} choices={entry.add} open={setForm} /> : null
      }
    >
      {accounts.length > 1 ? (
        <Row title="Order to use accounts" testid={`strategy-row-${key}`}>
          <Pills
            label={`${name} account strategy`}
            options={STRATEGIES}
            value={entry.strategy}
            disabled={!loaded}
            labels={STRATEGY_LABELS}
            titles={STRATEGY_TITLES}
            testid={`strategy-${key}`}
            onChange={(next) => void ops.setStrategy(next)}
          />
        </Row>
      ) : null}
      {accounts.length === 0 ? (
        <Note testid={`accounts-empty-${key}`}>No accounts</Note>
      ) : ordered ? (
        <>
          <div className="acct-head" data-testid={`accounts-head-${key}`}>
            <span title="Switch to this account automatically">Auto</span>
            <span>Account</span>
          </div>
          <RankedList
            testid={`accounts-rank-${key}`}
            // A reorder names every account, those out of the order last.
            onCommit={(next) =>
              ops.order([...next, ...accounts.filter((a) => !inOrder(a)).map((a) => a.id)])
            }
            items={accounts.filter(inOrder).map((row) => ({
              id: row.id,
              render: (handle: ReactNode, rank: number) => entryRow(row, handle, rank),
            }))}
            unranked={accounts
              .filter((a) => !inOrder(a))
              .map((row) => ({ id: row.id, render: () => entryRow(row, null, null) }))}
          />
        </>
      ) : (
        <div className="set-ranked" data-testid={`accounts-${key}`}>
          {accounts.map((row) => (
            <div key={row.id} className="set-ranked-item">
              {entryRow(row, null, null)}
            </div>
          ))}
        </div>
      )}
      {form}
    </Group>
  );
}
