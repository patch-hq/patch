// One provider's card on Settings → Providers: its accounts, ranked when there
// is more than one to choose between, how they are picked, and the one button
// that adds another (spec/10 § Choosing an account). The account list is shared
// settings (spec/01 § Settings): every change is a server write and the card
// settles on its answer.

import React from 'react';
import { View } from 'react-native';
import type { AccountStrategy } from '@patch/wire';
import { space } from '../../lib/theme';
import { SettingsSection } from '../SettingsSection';
import { AccountRow } from './AccountRow';
import { ActionMenu, moveAccount } from './accountRows';
import { NoticeRow } from './HostSwitcher';
import type { AddChoice } from './addChoices';
import type { ProviderEntry, SharedRow } from './providers';
import { Chips, Muted, SettingsButton } from './ui';
import { Row } from '../ui/Row';

const STRATEGIES: readonly AccountStrategy[] = [
  'priority',
  'round-robin',
  'soonest-reset',
  'least-used',
];
const STRATEGY_LABEL: Record<AccountStrategy, string> = {
  priority: 'Priority',
  'round-robin': 'Round robin',
  'soonest-reset': 'Soonest reset',
  'least-used': 'Least used',
};
/** What each strategy does, in one sentence (spec/10 § Backend credentials). */
const STRATEGY_HINT: Record<AccountStrategy, string> = {
  priority: 'The first account here that still has allowance',
  'round-robin': 'Each turn takes the next account along, spent evenly',
  'soonest-reset': 'The account whose weekly limit resets soonest',
  'least-used': 'The account with the most allowance left right now',
};

/** The one Add account button: a single choice starts straight away, several are offered in a menu. */
function AddAccount({
  entry,
  open,
}: {
  entry: ProviderEntry;
  open: (choice: AddChoice) => void;
}): React.ReactElement {
  const testID = `add-account-${entry.key}`;
  const [only] = entry.add;
  return only !== undefined && entry.add.length === 1 ? (
    <SettingsButton testID={testID} label="Add account" onPress={() => open(only)} />
  ) : (
    <ActionMenu
      testID={testID}
      label={`Add ${entry.name} account`}
      text="Add account"
      variant="primary"
      items={entry.add.map((c) => ({ id: c.id, label: c.label, testID: `${testID}-${c.id}` }))}
      onSelect={(id) => open(entry.add.find((c) => c.id === id)!)}
    />
  );
}

export function ProviderCard({ entry }: { entry: ProviderEntry }): React.ReactElement {
  const [adding, setAdding] = React.useState<AddChoice | null>(null);
  const [moving, setMoving] = React.useState(false);
  const { accounts, key, name } = entry;
  // An order only means something between accounts; one out of it is still
  // shown so it can be put back, or it would never be chosen.
  const ordered = accounts.length > 1 || accounts.some((a) => a.auto === false);
  const inOrder = (a: SharedRow): boolean => a.auto !== false;
  const ranked = accounts.filter(inOrder);
  const unranked = accounts.filter((a) => !inOrder(a));
  const move = (index: number, dir: -1 | 1): void => {
    setMoving(true);
    void entry
      .order([
        ...moveAccount(
          ranked.map((r) => r.id),
          index,
          dir,
        ),
        ...unranked.map((r) => r.id),
      ])
      .finally(() => setMoving(false));
  };
  const rowOf = (row: SharedRow, rank: number | null): React.ReactElement => (
    <AccountRow
      key={row.id}
      entry={entry}
      row={row}
      ordered={ordered}
      rank={rank}
      rankedCount={ranked.length}
      moving={moving}
      onMove={(dir) => move((rank ?? 0) - 1, dir)}
    />
  );

  return (
    <SettingsSection
      title={name}
      testID={`settings-provider-${key}`}
      footer={
        adding === null ? (
          <AddAccount entry={entry} open={setAdding} />
        ) : (
          <adding.Form onDone={() => setAdding(null)} />
        )
      }
    >
      {accounts.length > 1 ? (
        <Row testID={`strategy-row-${key}`} title="Order to use accounts" stack>
          <Chips
            options={STRATEGIES}
            selected={entry.strategy}
            labelOf={(s) => STRATEGY_LABEL[s]}
            hintOf={(s) => STRATEGY_HINT[s]}
            testIDPrefix={`strategy-${key}`}
            labelPrefix={`${name} strategy`}
            onSelect={(s) => void entry.setStrategy(s)}
          />
        </Row>
      ) : null}
      {accounts.length === 0 ? (
        <NoticeRow testID={`accounts-empty-${key}`} text="No accounts" />
      ) : (
        <>
          {ordered ? (
            <View
              testID={`accounts-head-${key}`}
              style={{ flexDirection: 'row', gap: space.md, paddingHorizontal: space.md + 2 }}
            >
              <Muted>Auto</Muted>
              <Muted>Account</Muted>
            </View>
          ) : null}
          {ranked.map((row, i) => rowOf(row, ordered ? i + 1 : null))}
          {unranked.map((row) => rowOf(row, null))}
        </>
      )}
    </SettingsSection>
  );
}
