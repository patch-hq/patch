// The account picker (spec/15 § Composer → Account): Automatic, then each connected account of the model's
// provider, with when a limited one is back. Mounted only while open, so the usage reads it triggers happen on demand.

import React from 'react';
import type { AccountChoice } from '@patch/wire';
import { AnchoredMenu } from './AnchoredMenu';
import type { PopoverControl } from './ui/Popover';
import { useUsageRefresh } from '../lib/useAccountChoice';
import type { AccountUsageRow } from '@patch/wire';

interface Props {
  of: PopoverControl;
  choice: AccountChoice;
  rows: readonly AccountUsageRow[];
  /** `null` is Automatic. */
  onSelect: (accountId: string | null) => void;
}

export function AccountMenu(props: Props): React.ReactElement | null {
  return props.of.isOpen ? <AccountMenuItems {...props} /> : null;
}

function AccountMenuItems({ of, choice, rows, onSelect }: Props): React.ReactElement {
  useUsageRefresh(rows);
  return (
    <AnchoredMenu
      of={of}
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
    />
  );
}
