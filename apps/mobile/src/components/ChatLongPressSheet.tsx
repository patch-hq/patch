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
  Pin,
  PinOff,
  Target,
  Trash2,
} from 'lucide-react-native';
import { create } from 'zustand';
import type { LucideIcon } from 'lucide-react-native';
import { isReservedSpecialThread, snoozeUntilDone as snoozeUntilDoneWith } from '@patch/wire';
import { type ChatRow as ChatRowT, isHidden, isSnoozed, useExperimental } from '@patch/client';
import { startVoiceNote } from '../lib/voiceNote';
import { deriveChatTitle } from '../lib/labels';
import { snoozeDeps } from '../lib/snoozeApply';
import { showSnoozeSheet } from './SnoozeSheet';
import { showTaskSheet } from './TaskSheets';
import {
  deleteChatRow,
  renameChatRow,
  setChatHidden,
  toggleArchive,
  togglePin,
  unsnoozeChat,
} from '../lib/chatRowActions';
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
      <PressableRow icon={Pencil} label="Save name" onPress={commit} />
    </View>
  );
}

export function ChatLongPressSheet(): React.ReactElement | null {
  const row = useSheetStore((s) => s.row);
  const page = useSheetStore((s) => s.page);
  const close = useSheetStore((s) => s.close);
  const setPage = useSheetStore((s) => s.setPage);
  const tasksOn = useExperimental('experimentalTasks');
  if (!row) return null;
  // Special threads cannot be snoozed (spec/04 § Snooze): the daemon rejects it, so it is not offered.
  const special = isReservedSpecialThread(row.chatId);
  const archived = row.status === 'archived';
  const items: (
    | false
    | { icon: LucideIcon; label: string; run: () => void; destructive?: true; stay?: true }
  )[] = [
    isHidden(row) && { icon: Eye, label: 'Show chat', run: () => setChatHidden(row.chatId, false) },
    !special && { icon: Pencil, label: 'Rename chat', stay: true, run: () => setPage('rename') },
    !special && {
      icon: Target,
      label: row.goalSet ? 'Edit goal' : 'Set goal',
      run: () => showGoalEditor({ chatId: row.chatId }),
    },
    tasksOn &&
      !special && {
        icon: ListTodo,
        label: 'Move to task',
        run: () => showTaskSheet({ kind: 'move-chat', chatId: row.chatId }),
      },
    {
      icon: row.pinned ? PinOff : Pin,
      label: row.pinned ? 'Unpin chat' : 'Pin chat',
      run: () => togglePin(row),
    },
    !special &&
      (isSnoozed(row)
        ? { icon: AlarmClockOff, label: 'Unsnooze chat', run: () => unsnoozeChat(row.chatId) }
        : { icon: AlarmClock, label: 'Snooze chat', run: () => showChatSnoozeSheet(row) }),
    !special &&
      row.status === 'active' &&
      !isHidden(row) && {
        icon: EyeOff,
        label: 'Hide chat',
        run: () => setChatHidden(row.chatId, true),
      },
    {
      icon: archived ? PackageOpen : Archive,
      label: archived ? 'Unarchive chat' : 'Archive chat',
      run: () => confirmArchive(row, () => toggleArchive(row)),
    },
    { icon: Mic, label: 'Send voice note', run: () => startVoiceNote(row.chatId) },
    { icon: Trash2, label: 'Delete chat', destructive: true, run: () => deleteChatRow(row) },
  ];
  return (
    <Sheet testID="chat-long-press-sheet" onClose={close} scroll={false}>
      <SheetHeader title={row.name ?? row.chatId} />
      {page === 'rename' ? (
        <RenamePage row={row} onDone={close} />
      ) : (
        <>
          {items.flatMap((item) =>
            item === false
              ? []
              : [
                  <PressableRow
                    key={item.label}
                    icon={item.icon}
                    label={item.label}
                    destructive={item.destructive === true}
                    onPress={() => {
                      if (item.stay !== true) close();
                      item.run();
                    }}
                  />,
                ],
          )}
        </>
      )}
    </Sheet>
  );
}
