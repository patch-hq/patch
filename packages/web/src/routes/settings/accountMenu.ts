// The ⋯ menu of one account: what its provider lets a person do to it.
// Each item comes from the provider's capabilities (providers.tsx), never from
// which provider it is.

import { useUiStore } from '../../stores/uiStore.js';
import { refreshUsageOnHosts } from './hostWrite.js';
import type { MenuItem } from './ActionMenu.js';
import type { ProviderEntry, SharedRow } from './providers.js';

export interface MenuActions {
  /** Draw the provider's sign-in under the row. */
  signIn: () => void;
  /** Open the provider's edit form in its card. */
  edit: () => void;
}

export function accountMenu(
  entry: ProviderEntry,
  row: SharedRow,
  actions: MenuActions,
): MenuItem[] {
  const id = `${entry.key}-${row.id}`;
  const { caps, ops } = entry;
  const ui = useUiStore.getState();
  const items: MenuItem[] = [];

  if (caps.refreshUsage && row.kind !== 'apiKey' && !row.bedrock) {
    items.push({
      label: 'Refresh usage',
      detail: 'Read it from the provider now, for example after a reset',
      testid: `account-refresh-${id}`,
      onSelect: () => void refreshUsageOnHosts(entry.key),
    });
  }
  items.push({
    label: 'Rename',
    testid: `account-rename-${id}`,
    onSelect: () =>
      void (async () => {
        const label = await ui.prompt({
          title: `Rename ${row.label}`,
          message: 'New name:',
          placeholder: row.label,
          confirmLabel: 'Rename',
        });
        if (label !== null && label.trim() !== '')
          await ops.update(row.id, { label: label.trim() });
      })(),
  });
  if (caps.editForm && row.bedrock) {
    items.push({ label: 'Edit', testid: `account-edit-${id}`, onSelect: actions.edit });
  }
  if (caps.replaceKey && row.kind === 'apiKey') {
    const { detail, placeholder } = caps.replaceKey;
    items.push({
      label: 'Replace key',
      detail,
      testid: `account-paste-${id}`,
      onSelect: () =>
        void (async () => {
          const key = await ui.prompt({
            title: `Replace the key for ${row.label}`,
            message: 'Paste the new key:',
            placeholder,
            confirmLabel: 'Replace',
          });
          if (key !== null && key.trim() !== '') await ops.update(row.id, { key: key.trim() });
        })(),
    });
  }
  if (caps.signIn && row.kind !== 'apiKey' && !row.bedrock) {
    items.push({
      label: row.connected ? 'Sign in again' : 'Sign in',
      detail: caps.signIn.detail,
      testid: `account-connect-${id}`,
      onSelect: actions.signIn,
    });
  }
  items.push({
    label: 'Remove',
    ...(row.bedrock ? {} : { detail: 'Forget this account everywhere' }),
    danger: true,
    testid: `account-remove-${id}`,
    onSelect: () =>
      void (async () => {
        const ok = await ui.confirm({
          title: `Remove ${row.label}`,
          message: `Remove ${row.label} from every host? Its row goes too.`,
          confirmLabel: 'Remove',
          danger: true,
        });
        if (ok) await ops.remove(row.id);
      })(),
  });
  return items;
}
