// Bottom-sheet row-actions menu for a chat row. Spec/15 § Row tools:
//   - Show (a hidden chat only)
//   - Set / edit goal
//   - Pin / unpin
//   - Snooze / Unsnooze
//   - Archive / Unarchive
//   - Send voice note
//   - Delete chat (last, away from the everyday three)
// Pin/Snooze/Archive are the swipe tray's three, in the same order as
// the web sidebar row's tools (`14-design-web.md` § Row tools — archive · pin · mic). Batch membership is automatic (spec/15 § Batch view)
// — no per-row toggle here.
//
// Opened from the row's ⋯ (kebab) affordance and from long-press. The raw wire
// event log is NOT a chat affordance — it is a developer surface via the CLI,
// per spec/15 ## Chat detail / spec/12 § Observability.
//
// A slim Zustand store drives it; call sites trigger via showChatLongPressSheet(row).

import React from 'react';
import { TextInput, View } from 'react-native';
import {
  Archive,
  AlarmClock,
  AlarmClockOff,
  Eye,
  EyeOff,
  ListTodo,
  Mic,
  PackageOpen,
  Pencil,
  Target,
  Trash2,
} from 'lucide-react-native';
import { create } from 'zustand';
import { PinIcon } from './PinIcon';
import {
  isReservedSpecialThread,
  archiveCancelledNote,
  errorCopy,
  snoozeUntilDone as snoozeUntilDoneWith,
} from '@patch/wire';
import {
  type ChatRow as ChatRowT,
  isHidden,
  isSnoozed,
  useChatStore,
  useExperimental,
} from '@patch/client';
import { useUiStore } from '../stores/uiStore';
import { startVoiceNote } from '../lib/voiceNote';
import { deriveChatTitle } from '../lib/labels';
import { snoozeDeps } from '../lib/snoozeApply';
import { showSnoozeSheet } from './SnoozeSheet';
import { showTaskSheet } from './TaskSheets';
import { api } from '../api/rest';
import { confirmArchive } from '../lib/confirmArchive';
import { showGoalEditor } from './goal/GoalEditorSheet';
import { space, typography, useTheme } from '../lib/theme';
import { PressableRow } from './ui/PressableRow';
import { Sheet } from './ui/Sheet';
import { SheetHeader } from './ui/SheetHeader';

interface SheetState {
  row: ChatRowT | null;
  /**
   * Which page the sheet is on. The presets REPLACE the actions rather than
   * expanding beneath them — a phone sheet that grew to eleven rows would push
   * its own bottom off the screen.
   */
  page: 'actions' | 'rename';
  show(row: ChatRowT, page?: SheetState['page']): void;
  close(): void;
  setPage(page: SheetState['page']): void;
}

const useSheetStore = create<SheetState>((set) => ({
  row: null,
  page: 'actions',
  show(row, page = 'actions') {
    set({ row, page });
  },
  close() {
    set({ row: null, page: 'actions' });
  },
  setPage(page) {
    set({ page });
  },
}));

export function showChatLongPressSheet(row: ChatRowT): void {
  useSheetStore.getState().show(row);
}

/** Open the Snooze sheet for a chat (spec/15 § Snooze sheet) — the row sheet's and the chat-detail kebab's "Snooze chat". */
export function showChatSnoozeSheet(row: ChatRowT): void {
  showSnoozeSheet({ kind: 'chat', chatId: row.chatId });
}

/** "Snooze until done" from a menu: at once, or on the sheet's goal step for a chat with nothing to wait on. */
export function snoozeUntilDone(row: ChatRowT): void {
  snoozeUntilDoneWith(snoozeDeps(), row, deriveChatTitle(row), () =>
    showSnoozeSheet({ kind: 'chat', chatId: row.chatId, step: 'goal' }),
  );
}

/**
 * Optimistic rename with an honest revert. Seeded from the STORED name, never
 * the displayed label, so a derived folder name is not promoted into a real one.
 * Empty clears the name back to the derived label.
 */
function renameChatRow(chatId: string, raw: string): void {
  const previous = useChatStore.getState().chats[chatId]?.name ?? null;
  const next = raw.trim() === '' ? null : raw.trim();
  if (next === previous) return;
  useChatStore.getState().patchRow(chatId, { name: next });
  void api.renameChat(chatId, next).catch((e: Error) => {
    useChatStore.getState().patchRow(chatId, { name: previous });
    useUiStore.getState().pushError(errorCopy.failed('rename'), { detail: e });
  });
}

function RenamePage({ row, onDone }: { row: ChatRowT; onDone: () => void }): React.ReactElement {
  const colors = useTheme();
  const [value, setValue] = React.useState(row.name ?? '');
  const commit = (): void => {
    onDone();
    renameChatRow(row.chatId, value);
  };
  return (
    <View>
      <TextInput
        testID="rename-input"
        accessibilityLabel="Chat name"
        value={value}
        onChangeText={setValue}
        onSubmitEditing={commit}
        autoFocus
        selectTextOnFocus
        returnKeyType="done"
        style={{ ...typography.body, color: colors.ink, paddingVertical: space.sm }}
      />
      <PressableRow
        bleed
        icon={<Pencil size={18} color={colors.ink2} />}
        label="Save name"
        onPress={commit}
      />
    </View>
  );
}

/** Archive/unarchive toggle — the one implementation the row sheet's Item and
 * the swipe-to-archive gesture (ChatRow.tsx) both call, so there is exactly
 * one place that decides what "archive" does. */
export function toggleArchive(row: ChatRowT): void {
  const archived = row.status !== 'archived';
  void api
    .archiveChat(row.chatId, archived)
    .then((res) => {
      const note = archived ? archiveCancelledNote(res.cancelled) : null;
      if (note) useUiStore.getState().pushOk('Archived', note);
    })
    .catch((e: Error) => {
      useUiStore
        .getState()
        .pushError(archived ? errorCopy.failed('archive') : errorCopy.failed('unarchive'), {
          detail: e,
        });
    });
}

/** Pin/unpin toggle — same reasoning as `toggleArchive`. */
export function togglePin(row: ChatRowT): void {
  const pinned = !row.pinned;
  void api.pinChat(row.chatId, pinned).catch((e: Error) => {
    useUiStore.getState().pushError(pinned ? errorCopy.failed('pin') : errorCopy.failed('unpin'), {
      detail: e,
    });
  });
}

/**
 * Delete a chat. Optimistic like the rest, so a refusal has to put the chat
 * back — the row AND its transcript — and say so, or it would vanish from the
 * list while it still exists on the host.
 */
export function deleteChatRow(row: ChatRowT): void {
  const held = useChatStore.getState().removeChat(row.chatId);
  void api.deleteChat(row.chatId).catch((e: Error) => {
    if (held) useChatStore.getState().restoreChat(held);
    useUiStore.getState().pushError(errorCopy.failed('delete'), { detail: e });
  });
}

/**
 * Unsnooze, toasting a refusal. Snoozing itself has one path only
 * (`applySnoozeSet` in lib/snoozeApply), which also moves you on from the open
 * chat; this one only brings a chat back, so it has nowhere to navigate.
 */
export function unsnoozeChat(chatId: string): void {
  void api.snoozeChat(chatId, null).catch((e: Error) => {
    useUiStore.getState().pushError(errorCopy.failed('unsnooze'), { detail: e });
  });
}

/**
 * Show a hidden chat (spec/04 § Hidden): `hidden: false` moves it into the
 * active list without sending it anything. The one implementation the sheet,
 * the swipe tray, the ⋯ menu and the Hidden bar all call. A refusal is toasted — never a silent no-op.
 */
export function showHiddenChat(chatId: string): void {
  void api.hideChat(chatId, false).catch((e: Error) => {
    useUiStore.getState().pushError(errorCopy.failed('show'), { detail: e });
  });
}

/**
 * Hide a running chat (spec/04 § Hidden): it keeps running but leaves the
 * list, and the host tells the agent it is now in hidden mode. A refusal is toasted.
 */
export function hideChat(chatId: string): void {
  void api.hideChat(chatId, true).catch((e: Error) => {
    useUiStore.getState().pushError(errorCopy.failed('hide'), { detail: e });
  });
}

export function ChatLongPressSheet(): React.ReactElement | null {
  const colors = useTheme();
  const row = useSheetStore((s) => s.row);
  const page = useSheetStore((s) => s.page);
  const close = useSheetStore((s) => s.close);
  const setPage = useSheetStore((s) => s.setPage);
  const tasksOn = useExperimental('experimentalTasks');
  if (!row) return null;
  return (
    <Sheet testID="chat-long-press-sheet" onClose={close} scroll={false}>
      <SheetHeader title={row.name ?? row.chatId} />
      {page === 'rename' ? (
        <RenamePage row={row} onDone={close} />
      ) : (
        <>
          {isHidden(row) && (
            <PressableRow
              bleed
              icon={<Eye size={18} color={colors.ink2} />}
              label="Show chat"
              onPress={() => {
                close();
                showHiddenChat(row.chatId);
              }}
            />
          )}
          {!isReservedSpecialThread(row.chatId) && (
            <PressableRow
              bleed
              icon={<Pencil size={18} color={colors.ink2} />}
              label="Rename chat"
              onPress={() => setPage('rename')}
            />
          )}
          {!isReservedSpecialThread(row.chatId) && (
            <PressableRow
              bleed
              icon={<Target size={18} color={colors.ink2} />}
              label={row.goalSet ? 'Edit goal' : 'Set goal'}
              onPress={() => {
                close();
                showGoalEditor({ chatId: row.chatId });
              }}
            />
          )}
          {/* spec/15 § Tasks grouping: files the chat under a task. */}
          {tasksOn && !isReservedSpecialThread(row.chatId) && (
            <PressableRow
              bleed
              icon={<ListTodo size={18} color={colors.ink2} />}
              label="Move to task"
              onPress={() => {
                close();
                showTaskSheet({ kind: 'move-chat', chatId: row.chatId });
              }}
            />
          )}
          <PressableRow
            bleed
            icon={<PinIcon pinned={row.pinned} size={18} />}
            label={row.pinned ? 'Unpin chat' : 'Pin chat'}
            onPress={() => {
              close();
              togglePin(row);
            }}
          />
          {/* Special threads cannot be snoozed (spec/04 § Snooze) — the
                  daemon rejects it, so the phone does not offer it. */}
          {!isReservedSpecialThread(row.chatId) &&
            (isSnoozed(row) ? (
              <PressableRow
                bleed
                icon={<AlarmClockOff size={18} color={colors.ink2} />}
                label="Unsnooze chat"
                onPress={() => {
                  close();
                  unsnoozeChat(row.chatId);
                }}
              />
            ) : (
              <PressableRow
                bleed
                icon={<AlarmClock size={18} color={colors.ink2} />}
                label="Snooze chat"
                onPress={() => {
                  close();
                  showChatSnoozeSheet(row);
                }}
              />
            ))}
          {!isReservedSpecialThread(row.chatId) && row.status === 'active' && !isHidden(row) && (
            <PressableRow
              bleed
              icon={<EyeOff size={18} color={colors.ink2} />}
              label="Hide chat"
              onPress={() => {
                close();
                hideChat(row.chatId);
              }}
            />
          )}
          <PressableRow
            bleed
            icon={
              row.status === 'archived' ? (
                <PackageOpen size={18} color={colors.ink2} />
              ) : (
                <Archive size={18} color={colors.ink2} />
              )
            }
            label={row.status === 'archived' ? 'Unarchive chat' : 'Archive chat'}
            onPress={() => {
              close();
              confirmArchive(row, () => toggleArchive(row));
            }}
          />
          <PressableRow
            bleed
            icon={<Mic size={18} color={colors.ink2} />}
            label="Send voice note"
            onPress={() => {
              close();
              startVoiceNote(row.chatId);
            }}
          />
          <PressableRow
            bleed
            icon={<Trash2 size={18} color={colors.red} />}
            label="Delete chat"
            destructive
            onPress={() => {
              close();
              deleteChatRow(row);
            }}
          />
        </>
      )}
    </Sheet>
  );
}
