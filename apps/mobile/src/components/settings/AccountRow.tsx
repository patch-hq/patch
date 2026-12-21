// One account in a provider's card: its name, its limit bars and when they
// were read, and a ⋯ menu. What else it says is decided in @patch/wire
// (accountRowView.ts): a state line only when the account cannot run.

import React from 'react';
import { View } from 'react-native';
import { accountStateLine } from '@patch/wire';
import { space } from '../../lib/theme';
import { formatReset } from '../../lib/usage';
import type { AnchoredMenuItem } from '../AnchoredMenu';
import { ActionMenu, moveItems, Rank, TextEntry } from './accountRows';
import { AutoCheckbox, BedrockForm, BedrockLines, BedrockTag } from './bedrock';
import type { ProviderEntry, SharedRow } from './providers';
import { UsageBars } from './UsageBars';
import { ErrorLine, Muted } from './ui';
import { Row } from '../ui/Row';
import { confirmDestructive } from '../../lib/dialogs';

type Panel = 'rename' | 'key' | 'signIn' | 'edit';

export function AccountRow({
  entry,
  row,
  ordered,
  rank,
  rankedCount,
  moving,
  onMove,
}: {
  entry: ProviderEntry;
  row: SharedRow;
  /** Whether the card is an order: the Auto box and rank are only drawn where there is one. */
  ordered: boolean;
  /** Its place in the order; null for an account with auto off. */
  rank: number | null;
  rankedCount: number;
  moving: boolean;
  onMove: (dir: -1 | 1) => void;
}): React.ReactElement {
  const [panel, setPanel] = React.useState<Panel | null>(null);
  const close = (): void => setPanel(null);
  const reading = entry.readings.get(row.id);
  const id = `${entry.key}-${row.id}`;
  const { bedrock } = row;
  const { signIn, replaceKey } = entry;
  // Two rows on one Claude organisation are one pool of credit under two
  // labels: failover between them has nowhere to go, so it is said.
  const twin =
    row.organizationId === undefined
      ? undefined
      : entry.accounts.find((r) => r.id !== row.id && r.organizationId === row.organizationId);
  const sub = [
    row.email !== undefined && row.email !== row.label ? row.email : null,
    row.kind === 'apiKey' ? 'API key' : null,
    row.last4 ? `ends ${row.last4}` : null,
  ].filter((x) => x !== null);
  const stateLine = accountStateLine(row.state, formatReset);

  const items: AnchoredMenuItem[] = [
    ...(rank === null ? [] : moveItems(`account-${id}`, rank - 1, rankedCount, moving)),
    { id: 'rename', label: 'Rename', testID: `account-${id}-rename` },
    ...(bedrock ? [{ id: 'edit', label: 'Edit', testID: `account-${id}-edit` }] : []),
    ...(replaceKey && row.kind === 'apiKey'
      ? [
          {
            id: 'key',
            label: 'Replace key',
            detail: replaceKey.detail,
            testID: `account-${id}-key`,
          },
        ]
      : []),
    ...(signIn && row.kind !== 'apiKey' && !bedrock
      ? [
          {
            id: 'signIn',
            label: row.connected ? 'Sign in again' : 'Sign in',
            detail: signIn.detail,
            testID: `account-${id}-connect`,
          },
        ]
      : []),
    {
      id: 'remove',
      label: 'Remove',
      ...(bedrock ? {} : { detail: 'Forget this account everywhere' }),
      testID: `account-${id}-remove`,
      destructive: true,
    },
  ];

  const onSelect = (action: string): void => {
    if (action === 'up') onMove(-1);
    else if (action === 'down') onMove(1);
    else if (action === 'remove') {
      confirmDestructive({
        title: `Remove ${row.label}?`,
        message: 'It is forgotten on every host.',
        action: 'Remove',
        onConfirm: () => void entry.remove(row.id),
      });
    } else setPanel(action as Panel);
  };

  return (
    <Row
      testID={`account-${id}`}
      title={row.label}
      subtitle={sub.length > 0 ? sub.join(' · ') : undefined}
      leading={
        ordered ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
            <AutoCheckbox
              testID={`account-${id}-auto`}
              label={`Switch to ${row.label} automatically`}
              checked={row.auto !== false}
              onChange={(auto) => void entry.update(row.id, { auto })}
            />
            {rank === null ? <View style={{ width: 22 }} /> : <Rank n={rank} />}
          </View>
        ) : undefined
      }
      right={
        <>
          {bedrock ? <BedrockTag testID={`account-${id}-tag`} /> : null}
          <ActionMenu
            testID={`account-${id}-menu`}
            label={`${row.label} actions`}
            items={items}
            onSelect={onSelect}
          />
        </>
      }
    >
      {stateLine !== null ? <Muted testID={`account-${id}-state`}>{stateLine}</Muted> : null}
      {twin ? (
        <Muted testID={`account-${id}-twin`}>
          Same {entry.name} account as {twin.label}
        </Muted>
      ) : null}
      {reading?.error ? <ErrorLine testID={`account-${id}-error`} message={reading.error} /> : null}
      {bedrock ? (
        <BedrockLines
          bedrock={bedrock}
          signedOut={!row.connected || reading?.connected === false}
          testID={`account-${id}-bedrock`}
        />
      ) : entry.windows.length > 0 && row.kind !== 'apiKey' ? (
        <UsageBars usage={reading?.usage} windows={entry.windows} testID={`account-${id}-usage`} />
      ) : null}
      {panel === 'rename' ? (
        <TextEntry
          testID={`account-${id}-rename`}
          label="Account name"
          placeholder={row.label}
          initial={row.label}
          submitLabel="Rename"
          save={(label) => entry.update(row.id, { label })}
          onDone={close}
        />
      ) : null}
      {panel === 'key' && replaceKey ? (
        <TextEntry
          testID={`account-${id}-key`}
          label={`New key for ${row.label}`}
          placeholder={replaceKey.placeholder}
          submitLabel="Replace"
          secure
          save={(key) => entry.update(row.id, { key })}
          onDone={close}
        />
      ) : null}
      {panel === 'signIn' && signIn ? <signIn.Flow accountId={row.id} onDone={close} /> : null}
      {panel === 'edit' && bedrock ? (
        <BedrockForm
          testID={`account-${id}-form`}
          editing={{
            accountId: row.id,
            initial: {
              label: row.label,
              auto: row.auto !== false,
              hostId: bedrock.hostId,
              awsProfile: bedrock.awsProfile,
              awsRegion: bedrock.awsRegion,
              regionPrefix: bedrock.regionPrefix,
              monthlyCapUsd: bedrock.monthlyCapUsd,
            },
          }}
          onDone={close}
        />
      ) : null}
    </Row>
  );
}
