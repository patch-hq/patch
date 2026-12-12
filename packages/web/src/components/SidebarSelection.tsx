// Multi-select over chat rows: the bulk-action bar, the bulk menu, and the archive/delete actions.

import type { JSX } from 'react';
import { useEffect } from 'react';
import { Pin, Archive, Clock, EyeOff, MailOpen } from 'lucide-react';
import { CloseIcon, DeleteIcon } from './icons.js';
import { archiveCancelledNote, errorCopy, count, plural, type ChatQuery } from '@patch/wire';
import { useChatStore } from '../stores/chatStore.js';
import { clearComposerDraft } from '../stores/composerDraftStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useSelectionStore } from '../stores/selectionStore.js';
import { api, ApiError } from '../api/rest.js';
import type { ChatRow } from '../stores/types.js';
import { chatsInProject } from '../lib/chatGroups.js';
import { setChatsRead } from '../lib/chatReadMarks.js';
import { leaveChats } from '../lib/leaveChats.js';
import { confirmArchive } from '../lib/confirmArchive.js';
import type { ContextMenuItem } from './ContextMenu.js';

/**
 * The bulk-action bar for a shift-click selection (spec/14 § Sidebar →
 * Selecting multiple rows). `N selected` plus archive / delete / clear — icons
 * with tooltips, no explainer copy (§ Copy — no helper text). It renders only
 * while a selection exists, and Esc clears it.
 */
export function SelectionBar(): JSX.Element | null {
  const selected = useSelectionStore((s) => s.selected);

  useEffect(() => {
    if (selected.length === 0) return;
    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') useSelectionStore.getState().clear();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected.length]);

  if (selected.length === 0) return null;

  return (
    <div className="sb-selection" data-testid="selection-bar">
      <span className="sel-count" data-testid="selection-count">
        {selected.length} selected
      </span>
      <button
        type="button"
        className="pin-btn"
        data-testid="selection-snooze"
        onClick={() => useUiStore.getState().openSnoozeSheet({ kind: 'chats', chatIds: selected })}
        title="Snooze selected"
        aria-label={`snooze ${selected.length} selected chats`}
      >
        <Clock size={14} aria-hidden />
      </button>
      <button
        type="button"
        className="pin-btn"
        data-testid="selection-archive"
        onClick={() => archiveSelected(selected)}
        title="Archive selected"
        aria-label={`archive ${selected.length} selected chats`}
      >
        <Archive size={14} aria-hidden />
      </button>
      <button
        type="button"
        className="pin-btn danger"
        data-testid="selection-delete"
        onClick={() => deleteSelected(selected)}
        title="Delete selected"
        aria-label={`delete ${selected.length} selected chats`}
      >
        <DeleteIcon size={14} aria-hidden />
      </button>
      <button
        type="button"
        className="pin-btn"
        data-testid="selection-clear"
        onClick={() => useSelectionStore.getState().clear()}
        title="Clear selection"
        aria-label="Clear selection"
      >
        <CloseIcon size={14} aria-hidden />
      </button>
    </div>
  );
}

/**
 * The right-click menu over a multi-selection (spec/14 § Row context menu): the
 * actions that make sense across several chats, each the single-row action
 * applied to every selected chat. Pin/Unpin follows the first selected chat.
 */
export function bulkContextItems(chatIds: string[]): ContextMenuItem[] {
  const chats = useChatStore.getState().chats;
  const pinTo = !(chats[chatIds[0]!]?.pinned ?? false);
  const each = (fn: (chatId: string) => void) => () => {
    for (const chatId of chatIds) fn(chatId);
    useSelectionStore.getState().clear();
  };
  return [
    {
      id: 'mark-unread',
      label: 'Mark as unread',
      icon: <MailOpen size={14} aria-hidden />,
      run: () => {
        void setChatsRead(chatIds, false);
        useSelectionStore.getState().clear();
      },
    },
    {
      id: 'pin',
      label: pinTo ? 'Pin' : 'Unpin',
      icon: <Pin size={14} aria-hidden />,
      run: each((chatId) => {
        useChatStore.getState().setPinned(chatId, pinTo);
        void api.pinChat(chatId, pinTo).catch((err) => {
          useChatStore.getState().setPinned(chatId, !pinTo);
          useUiStore.getState().pushError(errorCopy.failed('pin'), { detail: err as Error });
        });
      }),
    },
    {
      id: 'snooze',
      label: 'Snooze',
      icon: <Clock size={14} aria-hidden />,
      run: () => useUiStore.getState().openSnoozeSheet({ kind: 'chats', chatIds }),
    },
    {
      id: 'hide',
      label: 'Hide',
      icon: <EyeOff size={14} aria-hidden />,
      run: each((chatId) => {
        useChatStore.getState().patchRow(chatId, { hidden: true });
        void api.hideChat(chatId, true).catch((err) => {
          useChatStore.getState().patchRow(chatId, { hidden: false });
          useUiStore.getState().pushError(errorCopy.failed('hide'), { detail: err as Error });
        });
      }),
    },
    {
      id: 'archive',
      label: 'Archive',
      icon: <Archive size={14} aria-hidden />,
      run: () => archiveSelected(chatIds),
    },
    {
      id: 'delete',
      label: 'Delete',
      icon: <DeleteIcon size={14} />,
      danger: true,
      run: () => deleteSelected(chatIds),
    },
  ];
}

/**
 * Archive chats: its tabs close, each row flips optimistically and reverts with
 * a toast if the host refuses (NO FALLBACK: a failure is toasted, never swallowed).
 */
function archiveChats(chatIds: readonly string[]): void {
  markArchived(chatIds);
  const ui = useUiStore.getState();
  const store = useChatStore.getState();
  for (const chatId of chatIds) {
    void api
      .archiveChat(chatId, true)
      .then((res) => {
        const note = archiveCancelledNote(res.cancelled);
        if (note) ui.pushOk('Archived', note);
      })
      .catch((err) => {
        store.patchRow(chatId, { status: 'active' });
        ui.pushError(errorCopy.failed('archive'), { detail: err as Error });
      });
  }
}

/** Close the chats' tabs and show their rows archived. */
function markArchived(chatIds: readonly string[]): void {
  leaveChats(chatIds);
  const store = useChatStore.getState();
  for (const chatId of chatIds) store.patchRow(chatId, { status: 'archived' });
}

/** Archive `chatIds` once the user has confirmed a move of that many chats (and the loss of any open goal). */
function archiveAfterConfirm(
  chatIds: readonly string[],
  ask: { title: string; message: string; confirmLabel: string },
  afterwards?: () => void,
): void {
  if (chatIds.length === 0) return;
  const chats = useChatStore.getState().chats;
  void confirmArchive(
    chatIds.map((id) => chats[id]),
    ask,
  ).then((ok) => {
    if (!ok) return;
    archiveChats(chatIds);
    afterwards?.();
  });
}

const restoreHint = (n: number): string =>
  `(restore ${plural(n, 'it', 'any of them')} individually)`;

/** Archive every selected chat, after ONE confirm naming the count (the app's own modal). */
function archiveSelected(chatIds: string[]): void {
  const n = chatIds.length;
  archiveAfterConfirm(
    chatIds,
    {
      title: 'Archive chats',
      message: `Archive ${n} selected ${plural(n, 'chat')}? ${plural(n, 'It moves', 'They move')} to Archived ${restoreHint(n)}.`,
      confirmLabel: 'Archive',
    },
    () => useSelectionStore.getState().clear(),
  );
}

/**
 * Soft-delete every selected chat, after ONE confirm naming the count (the
 * app's own modal, never `window.confirm`). Recoverable from the Deleted
 * section, exactly like a single-chat delete.
 */
function deleteSelected(chatIds: string[]): void {
  if (chatIds.length === 0) return;
  const ui = useUiStore.getState();
  void ui
    .confirm({
      title: 'Delete chats',
      message: `Delete ${chatIds.length} selected ${plural(chatIds.length, 'chat')}? ${plural(chatIds.length, 'It moves', 'They move')} to Deleted and can be restored.`,
      confirmLabel: 'Delete',
      danger: true,
    })
    .then((ok) => {
      if (!ok) return;
      leaveChats(chatIds);
      for (const chatId of chatIds) {
        useChatStore.getState().patchRow(chatId, { status: 'deleted' });
        void api
          .deleteChat(chatId)
          // Deleted for real — its unsent composer text goes with it (spec/14
          // § Composer). A failed delete keeps what was typed.
          .then(() => clearComposerDraft(chatId))
          .catch((err) => {
            useChatStore.getState().patchRow(chatId, { status: 'active' });
            ui.pushError(errorCopy.failed('delete'), { detail: err as Error });
          });
      }
      useSelectionStore.getState().clear();
    });
}

/**
 * Archive the rows drawn under a project header (spec/14 § Folders). Each is the
 * same reversible per-chat archive; confirmed first since it moves many chats.
 */
export function archiveProject(name: string, rows: ChatRow[]): void {
  const n = rows.length;
  archiveAfterConfirm(
    rows.map((c) => c.chatId),
    {
      title: 'Archive project',
      message: `Archive the "${name}" project? ${plural(n, 'Its 1 chat moves', `Its ${n} chats move`)} to Archived ${restoreHint(n)}.`,
      confirmLabel: 'Archive',
    },
  );
}

/** Every chat of a project, whether or not this window has loaded it: all but the archived and deleted. */
function projectQuery(folder: string, hostId: string): ChatQuery {
  return {
    section: ['active', 'snoozed', 'hidden'],
    filters: { folders: [folder], hostIds: [hostId] },
  };
}

/**
 * "Archive all in project" — the wider of the folder header's two archive
 * buttons. `archiveProject` moves only the rows DRAWN under the header; this
 * asks the server to archive every chat the project has, the pinned, snoozed
 * and hidden ones and those not loaded here included. The user confirms the
 * count the server gives; if the project changed meanwhile the server refuses
 * with the new count and the user is asked again.
 */
export function archiveAllInProject(name: string, folder: string, hostId: string): void {
  const query = projectQuery(folder, hostId);
  const ui = useUiStore.getState();
  void (async () => {
    let total = (await api.queryChats({ query, limit: 0 })).total;
    while (total > 0) {
      const loaded = chatsInProject(Object.values(useChatStore.getState().chats), folder, hostId);
      const ok = await confirmArchive(loaded, {
        title: 'Archive all in project',
        message: `Archive ALL ${count(total, 'chat')} in "${name}", including any pinned, snoozed and hidden ones? ${plural(total, 'It moves', 'They move')} to Archived ${restoreHint(total)}.`,
        confirmLabel: 'Archive all',
      });
      if (!ok) return;
      try {
        await api.bulkChats({ action: 'archive', target: { query, expectedTotal: total } });
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          total = (err.body as { total: number }).total;
          continue;
        }
        throw err;
      }
      // The chats this window holds leave their tabs and flip now; the rest were never on screen.
      markArchived(
        chatsInProject(Object.values(useChatStore.getState().chats), folder, hostId).map(
          (c) => c.chatId,
        ),
      );
      return;
    }
  })().catch((err: unknown) => ui.pushError(errorCopy.failed('archive'), { detail: err as Error }));
}
