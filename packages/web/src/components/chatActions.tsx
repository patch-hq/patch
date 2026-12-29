// What can be done to a chat from its bar or its tab: the ⋯ menu's items and the
// dialogs some of them open. One owner, so the bar and the tab menu cannot drift.
import { useState, type JSX } from 'react';
import {
  SPECIAL_THREAD_IDS,
  chatMenuItems,
  errorCopy,
  goalSetOpen,
  sharedChatLink,
  type ChatMenuItemId,
} from '@patch/wire';
import {
  ArrowRightLeft,
  Clock,
  Copy,
  Eraser,
  EyeOff,
  GitFork,
  Link,
  ListPlus,
  Pencil,
  Pin,
  Power,
  ScrollText,
  ShieldOff,
  Target,
  Volume2,
  Wrench,
} from 'lucide-react';
import { api } from '../api/rest.js';
import { pinChat, setArchived, unsnoozeChat } from '../lib/chatChanges.js';
import { serverOrigin } from '../lib/serverOrigin.js';
import { leaveChats } from '../lib/leaveChats.js';
import { useReadAloud } from '../lib/readAloud.js';
import { deriveChatTitle } from '../lib/chatTitle.js';
import {
  submitChange,
  isHidden,
  isSnoozed,
  useChatStore,
  useExperimental,
  archiveLosesGoal,
  clearComposerDraft,
  type ChatRow,
  untrustChatFolder,
} from '@patch/client';
import { useSideThreadsStore } from '../stores/sideThreadsStore.js';
import { useUiStore } from '../stores/uiStore.js';
import type { ContextMenuItem } from './ContextMenu.js';
import { DeleteIcon, YinYangIcon } from './icons.js';
import { confirmArchive } from '../lib/confirmArchive.js';
import { MoveChatModal } from './MoveChatModal.js';
import { WakeEditModal } from './WakeEditModal.js';

const ICON = 14;
const SPECIAL_IDS: ReadonlySet<string> = new Set(Object.values(SPECIAL_THREAD_IDS));
export const isSpecialThread = (chatId: string): boolean => SPECIAL_IDS.has(chatId);

const fail = (verb: Parameters<typeof errorCopy.failed>[0], err: unknown): void =>
  useUiStore.getState().pushError(errorCopy.failed(verb), { detail: err as Error });

const copy = (text: string): void => {
  navigator.clipboard.writeText(text).then(
    () => useUiStore.getState().pushOk('Copied'),
    (err: unknown) => fail('copy', err),
  );
};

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
  await submitChange('chat.rename', { chatId, name });
}

/** A request the server shows at once; a refusal is toasted. */
async function ask(
  verb: Parameters<typeof errorCopy.failed>[0],
  call: () => Promise<unknown>,
): Promise<void> {
  try {
    await call();
  } catch (err) {
    fail(verb, err);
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
  editGoal: () => void;
} {
  const [dialog, setDialog] = useState<'wake' | 'move' | null>(null);
  const graph = useChatStore((s) => s.branchGraphs[row.chatId]);
  const branches = (graph?.branches ?? []).filter((b) => b.sideThread);
  const activeThread = useSideThreadsStore((s) => s.activeTabByChatId[row.chatId]);
  const { chatId } = row;
  const snoozed = isSnoozed(row);
  const ui = useUiStore.getState();
  const editGoal = (): void => ui.openGoalEditor({ chatId });
  const readAloudOn = useExperimental('experimentalReadAloud');
  const readAll = useReadAloud((s) => s.readAll);

  const openThread = (): void => {
    const target = branches.some((b) => b.branchId === activeThread)
      ? activeThread!
      : branches[branches.length - 1]!.branchId;
    useSideThreadsStore.getState().openThread(chatId, target);
  };

  const doing: Partial<Record<ChatMenuItemId, Omit<ContextMenuItem, 'id' | 'label'>>> = {
    rename: { icon: <Pencil size={ICON} aria-hidden />, run: () => void renameChat(chatId) },
    tools: { icon: <Wrench size={ICON} aria-hidden />, run: () => ui.setToolsPanelChatId(chatId) },
    context: {
      icon: <ScrollText size={ICON} aria-hidden />,
      run: () => ui.openContextPanel({ chatId }),
    },
    pin: { icon: <Pin size={ICON} aria-hidden />, run: () => pinChat(chatId, !row.pinned) },
    goal: { icon: <Target size={ICON} aria-hidden />, run: editGoal },
    wake: { icon: <Clock size={ICON} aria-hidden />, run: () => setDialog('wake') },
    tasks: { icon: <ListPlus size={ICON} aria-hidden />, run: () => ui.setTaskAddChatId(chatId) },
    threads: { icon: <GitFork size={ICON} aria-hidden />, run: openThread },
    'read-all': {
      icon: <Volume2 size={ICON} aria-hidden />,
      run: () => useReadAloud.getState().setReadAll(!readAll),
    },
    zen: { icon: <YinYangIcon size={ICON} />, run: () => ui.setZenMode(true) },
    'copy-link': {
      icon: <Link size={ICON} aria-hidden />,
      run: () => copy(sharedChatLink(chatId, serverOrigin())),
    },
    'copy-id': { icon: <Copy size={ICON} aria-hidden />, run: () => copy(chatId) },
    disable: {
      icon: <Power size={ICON} aria-hidden />,
      run: () => {
        const next = !row.disabled;
        void change(row, 'update', { disabled: next }, { disabled: !next }, () =>
          api.disableChat(chatId, next),
        );
      },
    },
    'clear-context': {
      icon: <Eraser size={ICON} aria-hidden />,
      run: () => {
        void api.rotateChat(chatId).catch((err: unknown) => fail('clear context', err));
      },
    },
    snooze: {
      icon: <Clock size={ICON} aria-hidden />,
      run: snoozed
        ? () => {
            unsnoozeChat(chatId);
          }
        : () => ui.openSnoozeSheet({ kind: 'chat', chatId }),
    },
    hide: {
      icon: <EyeOff size={ICON} aria-hidden />,
      run: () => {
        leaveChats([chatId]);
        void ask('hide', () => api.hideChat(chatId, true));
      },
    },
    'untrust-folder': {
      icon: <ShieldOff size={ICON} aria-hidden />,
      run: () => void untrustChatFolder(chatId),
    },
    move: { icon: <ArrowRightLeft size={ICON} aria-hidden />, run: () => setDialog('move') },
    delete: { icon: <DeleteIcon size={ICON} />, run: () => void deleteChat(row), danger: true },
  };
  const items = chatMenuItems(chatId, {
    pinned: row.pinned,
    snoozed,
    hidden: isHidden(row),
    archived: row.status === 'archived',
    active: row.status === 'active',
    disabled: row.disabled ?? false,
    hasGoal: goalSetOpen(row.goalSet),
    noTasks: row.todos.length === 0,
    hasThreads: branches.length > 0,
    ...(readAloudOn ? { readAll } : {}),
    canUntrustFolder: row.folderCanUntrust === true,
  }).flatMap(({ id, label }) => {
    const action = doing[id];
    return action ? [{ id, label, ...action }] : [];
  });
  return { items, dialogs: dialogs(), editGoal };

  function dialogs(): JSX.Element | null {
    const close = (): void => setDialog(null);
    if (dialog === 'move') return <MoveChatModal row={row} onClose={close} />;
    if (dialog === 'wake') return <WakeEditModal chatId={chatId} onClose={close} />;
    return null;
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
  leaveChats([row.chatId]);
  await submitChange('chat.delete', { chatId: row.chatId, deleted: true });
  clearComposerDraft(row.chatId);
}

/** Archive or unarchive; archiving closes the chat's tabs. */
export async function toggleArchive(row: ChatRow): Promise<void> {
  const archive = row.status !== 'archived';
  if (archive && archiveLosesGoal([row]) && !(await confirmArchive([row]))) return;
  if (archive) leaveChats([row.chatId]);
  setArchived(row.chatId, archive);
}
