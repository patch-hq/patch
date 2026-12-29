// ChatActionsMenu — the chat-detail header's ⋯ button and the anchored menu it
// opens (spec/15 § Chat detail). The items and their groups come from
// `chatKebabItems` (lib/chatActions); this component draws each group under its
// plain heading, puts Previous / Next in a low row at the bottom, and owns what
// each item does:
//
// - The call control is not here: it is the header's own button (ChatCallButton).
// - Read aloud turns read-everything on or off for this device (ticked when on).
// - New chat opens the type-first new-chat screen already set to THIS chat's
//   folder on THIS chat's host. Nothing is created until the first send.
// - Open a file pushes the Open a file screen; Find in chat opens the find bar.
// - Tools and Threads push their full-screen pages; the Manager's
//   menu adds Manager settings.
// - Set goal… opens the goal editor; Add tasks summons the status rows; Loop or wake… opens its sheet.
// - Copy link copies the chat's address for use outside the app.
// - Disable / Enable and Clear context are the special-thread switches, same
//   routes as web; the Manager's Auto-notify is the account-wide reach.
// - Snooze / Archive call the very functions the Chats-tab row tools call.
// - Move to… pushes the Move page; Delete (red) removes the chat and goes back.
// - Previous / Next open the chats either side of this one in the Chats tab's
//   order, replacing this screen.

import React, { useState, type ReactElement } from 'react';
import { Pressable } from 'react-native';
import { type Href, useRouter } from 'expo-router';
import { ChevronLeft, ChevronRight, MoreHorizontal } from 'lucide-react-native';
import { AnchoredMenu, type AnchoredMenuEntry } from './AnchoredMenu';
import { copyMessageText } from './MessageActions';
import { usePopover } from './ui/Popover';
import { showChatSnoozeSheet } from './ChatLongPressSheet';
import { unsnoozeChat, toggleArchive } from '../lib/chatRowActions';
import { CHAT_MENU_ICONS } from './chatMenuIcons';
import { chatKebabItems, KEBAB_HEADINGS, openNewChatHere } from '../lib/chatActions';
import { clearContext, toggleDisabled } from '../lib/chatMeta';
import { copiedChatLink } from '../lib/linkRouter';
import { toggleReach } from '../lib/reach';
import { useReadAloud } from '../lib/readAloud';
import {
  type ChatRow,
  isHidden,
  isSnoozed,
  submitChange,
  untrustChatFolder,
  useChatStore,
  useExperimental,
  usePreference,
} from '@patch/client';
import { roster, useRoster } from '../stores/rosterIndex';
import { useUiStore } from '../stores/uiStore';
import { space, useTheme } from '../lib/theme';
import { WakeSheet } from './WakeSheet';
import { markLeavingForArchive } from '../lib/leaveArchived';
import { confirmArchive } from '../lib/confirmArchive';
import { goalSetOpen } from '@patch/wire';
import { showGoalEditor } from './goal/GoalEditorSheet';
import { useOpenFileScreen } from '../lib/workspace';

/** Items whose test handles predate the grouped menu. */
const TEST_IDS: Readonly<Record<string, string>> = {
  'manager-settings': 'chat-manager-settings',
  'auto-notify': 'reach-switch',
};

/** The route of a chat's full-screen Tools page. */
function chatToolsRoute(chatId: string): `/chats/${string}/tools` {
  return `/chats/${chatId}/tools`;
}

export function ChatActionsMenu({
  chatId,
  row,
  onFind,
}: {
  chatId: string;
  row: ChatRow | undefined;
  onFind(): void;
}): ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const openFileScreen = useOpenFileScreen();
  const readAloud = useExperimental('experimentalReadAloud');
  const menu = usePopover();
  const readAll = useReadAloud((s) => s.readAll);
  const [wakeOpen, setWakeOpen] = useState(false);
  const autoNotify = usePreference((p) => p.reach === 'auto-notify');
  // Null at an end, or when this chat is outside the live list.
  const prev = useRoster(() => roster.neighbours(chatId).prev);
  const next = useRoster(() => roster.neighbours(chatId).next);
  const neighbours = { prev, next };
  const hasThreads = useChatStore((s) =>
    (s.branchGraphs[chatId]?.branches ?? []).some((b) => b.sideThread),
  );

  const kebab = chatKebabItems(chatId, {
    pinned: row?.pinned ?? false,
    snoozed: row !== undefined && isSnoozed(row),
    archived: row?.status === 'archived',
    hidden: row !== undefined && isHidden(row),
    disabled: row?.disabled ?? false,
    hasGoal: goalSetOpen(row?.goalSet),
    noTasks: row !== undefined && row.todos.length === 0,
    hasThreads,
    readAloud,
    readAll,
    autoNotify,
    canUntrustFolder: row?.folderCanUntrust === true,
  });
  const items: AnchoredMenuEntry[] = kebab.flatMap((i, n) => {
    const item = {
      ...i,
      icon: CHAT_MENU_ICONS[i.id],
      destructive: i.id === 'delete',
      testID: TEST_IDS[i.id] ?? `chat-menu-${i.id}`,
    };
    if (n > 0 && kebab[n - 1]!.section === i.section) return [item];
    const heading = { heading: KEBAB_HEADINGS[i.section] };
    return n > 0 ? [{ divider: true as const }, heading, item] : [heading, item];
  });
  items.push(
    { divider: true },
    {
      row: [
        {
          id: 'Previous chat',
          label: 'Previous',
          icon: ChevronLeft,
          testID: 'chat-prev',
          disabled: neighbours.prev === null,
        },
        {
          id: 'Next chat',
          label: 'Next',
          icon: ChevronRight,
          iconAfter: true,
          testID: 'chat-next',
          disabled: neighbours.next === null,
        },
      ],
    },
  );

  const onSelect = (id: string): void => {
    switch (id) {
      case 'open-file':
        openFileScreen();
        return;
      case 'find':
        onFind();
        return;
      case 'new-chat':
        openNewChatHere(router, chatId, row);
        return;
      case 'read-all':
        useReadAloud.getState().setReadAll(!readAll);
        return;
      case 'Previous chat':
      case 'Next chat': {
        const target = id === 'Previous chat' ? neighbours.prev : neighbours.next;
        if (target) router.replace(`/chats/${target}` as Href);
        return;
      }
      case 'manager-settings':
        router.push('/settings/manager' as Href);
        return;
      case 'auto-notify':
        void toggleReach();
        return;
      case 'tools':
        router.push(chatToolsRoute(chatId));
        return;
      case 'tasks':
        useUiStore.getState().setTaskAddChatId(chatId);
        return;
      case 'context':
        useUiStore.getState().openContextSheet({ chatId });
        return;
      case 'goal':
        showGoalEditor({ chatId });
        return;
      case 'threads':
        router.push(`/chats/${chatId}/threads`);
        return;
      case 'wake':
        setWakeOpen(true);
        return;
      case 'copy-link':
        void copyMessageText(copiedChatLink(chatId));
        return;
      case 'untrust-folder':
        void untrustChatFolder(chatId);
        return;
      case 'move':
        router.push(`/chats/${chatId}/move`);
        return;
      case 'disable':
        void toggleDisabled(chatId);
        return;
      case 'clear-context':
        void clearContext(chatId);
        return;
      case 'delete':
        void submitChange('chat.delete', { chatId, deleted: true });
        router.back();
        return;
      case 'archive':
        // Archiving takes the chat off the active list, so go back to it, as
        // Delete does; unarchiving keeps the user in the chat just restored.
        if (!row) return;
        confirmArchive(row, () => {
          const archiving = row.status !== 'archived';
          if (archiving) markLeavingForArchive(chatId);
          toggleArchive(row);
          if (archiving) router.back();
        });
        return;
      case 'snooze':
        if (!row) return;
        if (isSnoozed(row)) unsnoozeChat(chatId);
        else showChatSnoozeSheet(row);
        return;
      default:
        throw new Error(`unknown chat menu item: ${id}`);
    }
  };

  return (
    <>
      <Pressable
        ref={menu.ref}
        onPress={menu.open}
        style={{ padding: space.sm }}
        accessibilityRole="button"
        accessibilityLabel="More"
      >
        <MoreHorizontal size={22} color={colors.ink} />
      </Pressable>
      <AnchoredMenu of={menu} items={items} onSelect={onSelect} />
      {wakeOpen ? <WakeSheet chatId={chatId} onClose={() => setWakeOpen(false)} /> : null}
    </>
  );
}
