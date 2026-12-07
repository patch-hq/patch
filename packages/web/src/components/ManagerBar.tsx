// ManagerBar — the top of the Manager chat (spec/06 § Auto manager).
//
// One toggle, Auto manager: off stops the Manager's own sweeps (finished chats,
// scheduled rotation) and leaves the chat itself alone. Under it a collapsed
// panel holds the Manager's options, the same rows as Settings → Manager, so
// they can be adjusted without leaving the chat.

import type { JSX } from 'react';
import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { api } from '../api/rest.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import type { ChatRow } from '../stores/types.js';
import { errorCopy } from '@patch/wire';
import { Toggle } from './Toggle.js';
import { ManagerOptions } from '../routes/settings/ManagerPage.js';

export function ManagerBar({ row }: { row: ChatRow }): JSX.Element {
  const patchRow = useChatStore((s) => s.patchRow);
  const pushError = useUiStore((s) => s.pushError);
  const [open, setOpen] = useState(false);
  const auto = !row.disabled;

  async function setAuto(next: boolean): Promise<void> {
    patchRow(row.chatId, { disabled: !next });
    try {
      await api.disableChat(row.chatId, !next);
    } catch (err) {
      patchRow(row.chatId, { disabled: next });
      pushError(errorCopy.failed('update'), { detail: (err as Error).message });
    }
  }

  return (
    <div className="manager-bar" data-testid="manager-bar">
      <div className="manager-bar-head">
        <button
          type="button"
          className="manager-bar-options"
          aria-expanded={open}
          data-testid="manager-options-toggle"
          onClick={() => setOpen((o) => !o)}
        >
          {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
          Options
        </button>
        <Toggle
          checked={auto}
          onChange={(next) => void setAuto(next)}
          label="Auto manager"
          testid="manager-auto"
        />
      </div>
      {open ? (
        <div className="manager-bar-panel" data-testid="manager-options-panel">
          <ManagerOptions />
        </div>
      ) : null}
    </div>
  );
}
