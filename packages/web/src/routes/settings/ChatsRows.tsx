// The Chats rows no generic row can draw: the account the automatic jobs run on,
// the models of the small jobs, and the sidebar's project order (a device preference).

import { saveSettings, useListViewStore, usePreference, usePreferencesStore } from '@patch/client';
import { useEffect, useState, type JSX } from 'react';
import { CHAT_SORTS, type GroupSort } from '../../lib/chatGroups.js';
import { useUiStore } from '../../stores/uiStore.js';
import {
  accountsForBackend,
  BACKGROUND_ACCOUNT_AUTO,
  parseSmallJobModels,
  errorCopy,
} from '@patch/wire';
import { Row } from './ui.js';
import { Select } from '../../components/Select.js';

/**
 * The models the small one-shot jobs run on, set model first (spec/02 § Small
 * jobs). Committed on Enter or blur; a list the wire refuses is said and the
 * field goes back to what is saved.
 */
export function SmallJobModelsRow(): JSX.Element {
  const saved = usePreference((p) => p.smallJobModels);
  const pushError = useUiStore((s) => s.pushError);
  const text = saved.join(', ');
  const [draft, setDraft] = useState(text);
  useEffect(() => setDraft(text), [text]);
  function commit(): void {
    if (draft.trim() === text) return;
    const parsed = parseSmallJobModels(draft);
    if ('error' in parsed) {
      pushError(errorCopy.title('invalidValue'), { detail: parsed.error });
      setDraft(text);
      return;
    }
    void saveSettings('Small-job models', { smallJobModels: parsed.models }).then((ok) => {
      if (!ok) setDraft(text);
    });
  }
  return (
    <Row title="Models" testid="small-job-models" className="stack">
      <input
        type="text"
        aria-label="Models"
        value={draft}
        data-testid="small-job-models-input"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
    </Row>
  );
}

/** Which Claude account the automatic jobs run on (spec/10 § Choosing an account). */
export function BackgroundAccountRow(): JSX.Element {
  const saved = usePreference((p) => p.backgroundAccount);
  const secrets = usePreferencesStore((s) => s.shared?.secrets);
  const accounts = accountsForBackend<{ id: string; label: string }>(secrets, 'claude-code') ?? [];
  const held = saved === BACKGROUND_ACCOUNT_AUTO || accounts.some((a) => a.id === saved);
  return (
    <Row title="Account" testid="background-account">
      <Select
        aria-label="Account"
        value={saved}
        data-testid="background-account-select"
        onChange={(e) => void saveSettings('Account', { backgroundAccount: e.target.value })}
      >
        <option value={BACKGROUND_ACCOUNT_AUTO}>Automatic</option>
        {held ? null : <option value={saved}>{saved} (not held)</option>}
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {a.label}
          </option>
        ))}
      </Select>
    </Row>
  );
}

export function GroupSortRow(): JSX.Element {
  const groupSort = useListViewStore((s) => s.groupSort);
  const setList = useListViewStore((s) => s.set);
  return (
    <Row title="Order projects by" testid="group-sort">
      <Select
        aria-label="Order projects by"
        value={groupSort}
        data-testid="group-sort-select"
        onChange={(e) => setList({ groupSort: e.target.value as GroupSort })}
      >
        <option value="same-as-chats">Same as chats</option>
        {CHAT_SORTS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
    </Row>
  );
}
