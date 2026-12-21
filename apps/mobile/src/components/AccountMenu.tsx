// The account picker (spec/15 § Composer → Account): Automatic, then each connected account of the model's
// provider, with when a limited one is back. Mounted only while open, so the usage reads it triggers happen on demand.

import React from 'react';
import type { AccountChoice } from '@patch/wire';
import { AnchoredMenu } from './AnchoredMenu';
import { useUsageRefresh } from '../lib/useAccountChoice';
import type { AccountUsageRow } from '@patch/wire';

export function AccountMenu({
  visible,
  choice,
  rows,
  onSelect,
  onDismiss,
}: {
  visible: boolean;
  choice: AccountChoice;
  rows: readonly AccountUsageRow[];
  /** `null` is Automatic. */
  onSelect: (accountId: string | null) => void;
  onDismiss: () => void;
}): React.ReactElement | null {
  if (!visible) return null;
  return <AccountMenuItems choice={choice} rows={rows} onSelect={onSelect} onDismiss={onDismiss} />;
}

function AccountMenuItems({
  choice,
  rows,
  onSelect,
  onDismiss,
}: Omit<Parameters<typeof AccountMenu>[0], 'visible'>): React.ReactElement {
  useUsageRefresh(rows);
  return (
    <AnchoredMenu
      visible
      items={choice.options.map((o) => {
        const detail =
          o.id === null && choice.automaticOn !== undefined && choice.pinned === null
            ? `Starts on ${choice.automaticOn}`
            : o.detail;
        return {
          id: o.id ?? '',
          label: o.label,
          ...(detail === undefined ? {} : { detail }),
          testID: o.id === null ? 'account-option-automatic' : `account-option-${o.id}`,
          selected: o.id === choice.pinned,
        };
      })}
      onSelect={(id) => onSelect(id === '' ? null : id)}
      onDismiss={onDismiss}
      placement="bottom"
    />
  );
}
