// What can be done to a chat from its bar or its tab: the ⋯ menu's items and the
// dialogs some of them open. One owner, so the bar and the tab menu cannot drift.
import { useState, type JSX } from 'react';
import { useNavigate } from 'react-router-dom';
import { SPECIAL_THREAD_IDS, errorCopy } from '@patch/wire';
import {
  ArrowRightLeft,
  Clock,
  Copy,
  Eraser,
  EyeOff,
  GitFork,
  ListPlus,
  Pencil,
  Power,
  Target,
  Wrench,
} from 'lucide-react';
import { api } from '../api/rest.js';
import { navigateAfterArchive } from '../lib/archiveNav.js';
import { openPath } from '../lib/open.js';
import { applySnooze } from '../lib/snoozeApply.js';
import { UNTIL_COMPLETE_PRESET } from '../lib/snoozePresets.js';
import { deriveChatTitle } from '../lib/chatTitle.js';
import { stripMarkdown } from '../lib/stripMarkdown.js';
import { useChatStore } from '../stores/chatStore.js';
import { clearComposerDraft } from '../stores/composerDraftStore.js';
import { useSideThreadsStore } from '../stores/sideThreadsStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { isHidden, isSnoozed, type ChatRow } from '../stores/types.js';
import type { ContextMenuItem } from './ContextMenu.js';
import { DeleteIcon, YinYangIcon } from './icons.js';
import { GoalEditor, planOf, type GoalDraft } from './GoalEditor.js';
import { MoveChatModal } from './MoveChatModal.js';
import { WakeEditModal } from './WakeEditModal.js';

const ICON = 14;
const SPECIAL_IDS: ReadonlySet<string> = new Set(Object.values(SPECIAL_THREAD_IDS));
/** Where archive/hide send you when they put the open chat away. */
export const leaveTo = (path: string): void => openPath(path);
export const isSpecialThread = (chatId: string): boolean => SPECIAL_IDS.has(chatId);

const fail = (verb: Parameters<typeof errorCopy.failed>[0], err: unknown): void =>
  useUiStore.getState().pushError(errorCopy.failed(verb), { detail: (err as Error).message });

/** Ask for a new name and apply it. The stored name seeds the field, not the derived title. */
export async function renameChat(chatId: string): Promise<void> {
  const row = useChatStore.getState().chats[chatId];
  if (!row) throw new Error(`Cannot rename ${chatId}: no such chat`);
  const answer = await useUiStore.getState().prompt({
    title: 'Rename chat',
    initialValue: row.name ?? '',
    confirmLabel: 'Rename',
  });
  if (answer === null) return;
  const name = answer.trim() === '' ? null : answer.trim();
  if (name === row.name) return;
  const patch = useChatStore.getState().patchRow;
  patch(chatId, { name });
  try {
    await api.renameChat(chatId, name);
  } catch (err) {
    patch(chatId, { name: row.name });
    fail('rename', err);
  }
}

/** Optimistic change to the row, reverted with a toast if the server refuses. */
async function change(
  row: ChatRow,
  verb: Parameters<typeof errorCopy.failed>[0],
  next: Partial<ChatRow>,
  undo: Partial<ChatRow>,
  call: () => Promise<unknown>,
): Promise<void> {
  const patch = useChatStore.getState().patchRow;
  patch(row.chatId, next);
  try {
    await call();
  } catch (err) {
    patch(row.chatId, undo);
    fail(verb, err);
  }
}

export function useChatMenu(row: ChatRow): {
  items: ContextMenuItem[];
  dialogs: JSX.Element | null;
} {
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<'goal' | 'wake' | 'move' | null>(null);
  const branches = useChatStore((s) => s.branchGraphs[row.chatId]?.branches ?? []).filter(
    (b) => b.sideThread,
  );
  const activeThread = useSideThreadsStore((s) => s.activeTabByChatId[row.chatId]);
  const special = isSpecialThread(row.chatId);
  const { chatId } = row;
  const ui = useUiStore.getState();
  const item = (
    id: string,
    label: string,
    icon: JSX.Element,
    run: () => void,
    danger?: boolean,
  ): ContextMenuItem => ({ id, label, icon, run, ...(danger ? { danger } : {}) });

  const saveGoal = (d: GoalDraft, thenSnooze = false): void => {
    const previous = row.goal ?? null;
    const previousPlan = planOf(row);
    useChatStore.getState().setGoal(chatId, d.goal, d.plan);
    const send =
      Object.keys(d.plan).length === 0
        ? api.setGoal(chatId, d.goal)
        : api.setGoal(chatId, d.goal, d.plan);
    void send
      .then(() => {
        if (!thenSnooze) return;
        applySnooze({
          targets: [row],
          until: UNTIL_COMPLETE_PRESET.resolve(),
          name: stripMarkdown(deriveChatTitle(row.name ?? null)),
          isProject: false,
          navigate,
        });
      })
      .catch((err) => {
        useChatStore.getState().setGoal(chatId, previous, previousPlan);
        fail('set goal', err);
      });
  };

  const openThread = (): void => {
    const target = branches.some((b) => b.branchId === activeThread)
      ? activeThread!
      : branches[branches.length - 1]!.branchId;
    useSideThreadsStore.getState().openThread(chatId, target);
  };

  const items: ContextMenuItem[] = [
    ...(special
      ? []
      : [
          item(
            'rename',
            'Rename',
            <Pencil size={ICON} aria-hidden />,
            () => void renameChat(chatId),
          ),
        ]),
    item('tools', 'Tools', <Wrench size={ICON} aria-hidden />, () =>
      ui.setToolsPanelChatId(chatId),
    ),
    item('goal', 'Set goal…', <Target size={ICON} aria-hidden />, () => setDialog('goal')),
    item('wake', 'Loop or wake…', <Clock size={ICON} aria-hidden />, () => setDialog('wake')),
    ...(row.todos.length === 0
      ? [
          item('tasks', 'Add tasks', <ListPlus size={ICON} aria-hidden />, () =>
            ui.setTaskAddChatId(chatId),
          ),
        ]
      : []),
    ...(branches.length > 0
      ? [item('threads', 'Threads', <GitFork size={ICON} aria-hidden />, openThread)]
      : []),
    item('zen', 'Zen mode', <YinYangIcon size={ICON} />, () => ui.setZenMode(true)),
    item('copy-id', 'Copy chat ID', <Copy size={ICON} aria-hidden />, () => {
      navigator.clipboard.writeText(chatId).catch((err: unknown) => fail('copy', err));
    }),
  ];

  if (special) {
    if (chatId !== SPECIAL_THREAD_IDS.manager) {
      items.push(
        item(
          'disable',
          row.disabled ? 'Enable' : 'Disable',
          <Power size={ICON} aria-hidden />,
          () => {
            const next = !row.disabled;
            void change(row, 'update', { disabled: next }, { disabled: !next }, () =>
              api.disableChat(chatId, next),
            );
          },
        ),
      );
    }
    items.push(
      item('clear-context', 'Clear context', <Eraser size={ICON} aria-hidden />, () => {
        void api.rotateChat(chatId).catch((err: unknown) => fail('clear context', err));
      }),
    );
    return { items, dialogs: dialogs() };
  }

  items.push(
    isSnoozed(row)
      ? item('snooze', 'Unsnooze', <Clock size={ICON} aria-hidden />, () => {
          void change(
            row,
            'unsnooze',
            { snoozedUntil: null },
            { snoozedUntil: row.snoozedUntil },
            () => api.snoozeChat(chatId, null),
          );
        })
      : item('snooze', 'Snooze…', <Clock size={ICON} aria-hidden />, () =>
          ui.openSnoozeSheet({ kind: 'chat', chatId }),
        ),
  );
  if (row.status === 'active' && !isHidden(row)) {
    items.push(
      item('hide', 'Hide', <EyeOff size={ICON} aria-hidden />, () => {
        navigateAfterArchive(leaveTo, [chatId]);
        void change(row, 'hide', { hidden: true }, { hidden: false }, () =>
          api.hideChat(chatId, true),
        );
      }),
    );
  }
  items.push(
    item('move', 'Move to…', <ArrowRightLeft size={ICON} aria-hidden />, () => setDialog('move')),
    item('delete', 'Delete', <DeleteIcon size={ICON} />, () => void deleteChat(row), true),
  );
  return { items, dialogs: dialogs() };

  function dialogs(): JSX.Element | null {
    const close = (): void => setDialog(null);
    if (dialog === 'move') return <MoveChatModal row={row} onClose={close} />;
    if (dialog === 'wake') return <WakeEditModal chatId={chatId} onClose={close} />;
    if (dialog !== 'goal') return null;
    return (
      <GoalEditor
        goal={row.goal ?? null}
        plan={planOf(row)}
        onSave={saveGoal}
        onSaveAndSnooze={(d) => saveGoal(d, true)}
        onClose={close}
      />
    );
  }
}

/** Soft delete: the chat moves to Deleted and can be restored from the sidebar. */
export async function deleteChat(row: ChatRow): Promise<void> {
  const ok = await useUiStore.getState().confirm({
    title: 'Delete chat',
    message: `Delete chat "${deriveChatTitle(row.name)}"? It moves to Deleted and can be restored from the sidebar.`,
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!ok) return;
  await change(row, 'delete', { status: 'deleted' }, { status: 'active' }, async () => {
    await api.deleteChat(row.chatId);
    clearComposerDraft(row.chatId);
  });
}

/** Archive or unarchive; archiving the open chat moves you on to the next one. */
export async function toggleArchive(row: ChatRow): Promise<void> {
  const archive = row.status !== 'archived';
  if (archive) navigateAfterArchive(leaveTo, [row.chatId]);
  await change(
    row,
    archive ? 'archive' : 'unarchive',
    { status: archive ? 'archived' : 'active' },
    { status: archive ? 'active' : 'archived' },
    () => api.archiveChat(row.chatId, archive),
  );
}
