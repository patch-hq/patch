// ChatActionsMenu — the chat-detail header's ⋯ button and the anchored menu it
// opens (spec/15 § Chat detail). The items come from `chatKebabItems`
// (lib/chatActions); this component owns what each one does:
//
// - New chat opens the type-first new-chat screen already set to THIS chat's
//   folder on THIS chat's host — the web header's New chat, "another one
//   here". Nothing is created until the first send (spec/15 § New chat flow).
//   A special thread's folder is its own private working dir, not a project,
//   so from one the screen opens on its usual default.
// - Previous / Next sit on one row at the top and open the chats either side of
//   this one in the Chats tab's order, replacing this screen.
// - Call starts a sustained voice call. With the experimental Voice calls switch on, Video call,
//   Hands-free and Voice settings sit with it.
// - The Manager's menu also holds its settings and the account-wide reach.
// - Tools pushes the full-screen per-chat tools page (app/chats/[chatId]/tools).
// - Documents pushes the chat-folder document browser (app/chats/[chatId]/docs).
// - Add tasks (only while the chat has no list) summons the task bar, open;
//   Set goal… does the same for the goal row.
// - Threads opens the side threads screen; Copy chat ID copies the id.
// - Move to… pushes the Move page (app/chats/[chatId]/move): another host,
//   and the folder the chat will run in there.
// - Show / Pin / Snooze / Archive call the very functions the Chats-tab row
//   tools call.
// - Disable / Enable is the special-thread off switch, same route as web.
// - Clear context retires the special thread's session and starts fresh with
//   a handoff digest, same route as web (spec/06 § Session rotation).
// - Delete (last, red) removes the chat and returns to the list.

import React, { useState, type ReactElement } from 'react';
import { Pressable } from 'react-native';
import { type Href, useRouter } from 'expo-router';
import {
  ChevronLeft,
  ChevronRight,
  Hand,
  MoreHorizontal,
  Phone,
  Settings,
  SlidersHorizontal,
  Video,
  Volume2,
} from 'lucide-react-native';
import { SPECIAL_THREAD_IDS, isReservedSpecialThread, errorCopy } from '@patch/wire';
import { AnchoredMenu, type AnchoredMenuEntry } from './AnchoredMenu';
import {
  hideChat,
  showChatSnoozeSheet,
  snoozeUntilDone,
  unsnoozeChat,
  showHiddenChat,
  toggleArchive,
} from './ChatLongPressSheet';
import { CHAT_MENU_ICONS } from './chatMenuIcons';
import { copyMessageText } from './MessageActions';
import { chatKebabItems } from '../lib/chatActions';
import { docsRoute } from '../lib/docEditor';
import { clearContext, toggleDisabled } from '../lib/chatMeta';
import { startCall, startVoiceCall } from '../lib/voiceCall';
import { startVideoCall } from '../lib/callVideo';
import { toggleReach } from '../lib/reach';
import { useExperimental, useSettingsStore } from '../stores/settingsStore';
import { useReadAloud } from '../lib/readAloud';
import { api } from '../api/rest';
import { useChatStore } from '../stores/chatStore';
import { roster, useRoster } from '../stores/rosterIndex';
import { useUiStore } from '../stores/uiStore';
import { isHidden, isSnoozed, type ChatRow } from '../stores/types';
import { space, useTheme } from '../lib/theme';
import { WakeSheet } from './WakeSheet';
import { markLeavingForArchive } from '../lib/leaveArchived';
import { navigateAfterSnooze } from '../lib/snoozeNav';

/** The route of a chat's full-screen Tools page. */
function chatToolsRoute(chatId: string): `/chats/${string}/tools` {
  return `/chats/${chatId}/tools`;
}

export function ChatActionsMenu({
  chatId,
  row,
}: {
  chatId: string;
  row: ChatRow | undefined;
}): ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const readAll = useReadAloud((s) => s.readAll);
  const readRate = useReadAloud((s) => s.rate);
  const [wakeOpen, setWakeOpen] = useState(false);
  const experimental = useExperimental('experimentalCalls');
  const autoNotify = useSettingsStore((s) => s.data?.preferences.reach === 'auto-notify');
  const isManager = chatId === SPECIAL_THREAD_IDS.manager;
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
    noTasks: row !== undefined && row.todos.length === 0,
    hasThreads,
    readAll,
    readRate,
  });
  const hasCall = kebab.some((i) => i.id === 'call');
  const rest = kebab
    .filter((i) => i.id !== 'call')
    .map((i) => ({ ...i, icon: CHAT_MENU_ICONS[i.id], destructive: i.id === 'delete' }));
  const items: AnchoredMenuEntry[] = [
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
    { divider: true },
  ];
  if (hasCall) {
    items.push({ id: 'call', label: 'Call', icon: Phone, testID: 'call-menu-call' });
    if (experimental) {
      items.push(
        { id: 'Video call', label: 'Video call', icon: Video, testID: 'chat-video-call' },
        { id: 'Hands-free', label: 'Hands-free', icon: Hand, testID: 'call-menu-hands-free' },
        {
          id: 'Voice settings',
          label: 'Voice settings',
          icon: SlidersHorizontal,
          testID: 'call-menu-settings',
        },
      );
    }
    items.push({ divider: true });
  }
  if (isManager) {
    items.push(
      {
        id: 'Manager settings',
        label: 'Manager settings',
        icon: Settings,
        testID: 'chat-manager-settings',
      },
      {
        id: 'Auto-notify',
        label: 'Auto-notify',
        icon: Volume2,
        testID: 'reach-switch',
        selected: autoNotify,
      },
      { divider: true },
    );
  }
  items.push(...rest);

  const newChatHere = (): void => {
    if (isReservedSpecialThread(chatId)) {
      router.push('/new-chat');
      return;
    }
    // No fallback to the picker: a chat whose host is not known yet (not yet
    // spawned) has no "here" to start another in, and saying so is honest.
    if (!row || row.hostId === '' || row.folder === '') {
      useUiStore.getState().pushError(errorCopy.title('hostNotFound'));
      return;
    }
    router.push({
      pathname: '/new-chat',
      params: { hostId: row.hostId, folder: row.folder },
    });
  };

  // AnchoredMenu dismisses itself before calling this.
  const onSelect = (id: string): void => {
    switch (id) {
      case 'read-speed':
        useReadAloud.getState().cycleRate();
        return;
      case 'new-chat':
        newChatHere();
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
      case 'call':
        void startCall(chatId);
        return;
      case 'Video call':
        void startVideoCall(chatId);
        return;
      case 'Hands-free':
        startVoiceCall(chatId, 'hands-free');
        return;
      case 'Voice settings':
        router.push('/settings/voice' as Href);
        return;
      case 'Manager settings':
        router.push('/settings/manager' as Href);
        return;
      case 'Auto-notify':
        void toggleReach();
        return;
      case 'tools':
        router.push(chatToolsRoute(chatId));
        return;
      case 'documents':
        router.push(docsRoute(chatId));
        return;
      case 'tasks':
        useUiStore.getState().setTaskAddChatId(chatId);
        return;
      case 'goal':
        useUiStore.getState().setGoalEditChatId(chatId);
        return;
      case 'threads':
        router.push(`/chats/${chatId}/threads`);
        return;
      case 'copy-id':
        void copyMessageText(chatId);
        return;
      case 'hide':
        // Hiding takes the chat off the active list, so move on as Archive does.
        navigateAfterSnooze([chatId], router);
        hideChat(chatId);
        return;
      case 'snooze-until-done':
        if (row) snoozeUntilDone(row);
        return;
      case 'wake':
        setWakeOpen(true);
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
        void api.deleteChat(chatId);
        useChatStore.getState().removeChat(chatId);
        router.back();
        return;
      case 'archive':
        // Archiving takes the chat off the active list, so go back to it, as
        // Delete does; unarchiving keeps the user in the chat just restored.
        if (!row) return;
        {
          const archiving = row.status !== 'archived';
          if (archiving) markLeavingForArchive(chatId);
          toggleArchive(row);
          if (archiving) router.back();
        }
        return;
      case 'show':
        // Showing moves the chat into the active list; the user stays in it.
        showHiddenChat(chatId);
        return;
      case 'snooze':
        if (!row) return;
        if (isSnoozed(row)) unsnoozeChat(chatId);
        else showChatSnoozeSheet(row);
        return;
      case 'pin': {
        const pinned = !(row?.pinned ?? false);
        useChatStore.getState().setPinned(chatId, pinned);
        void api.pinChat(chatId, pinned);
        return;
      }
      default:
        throw new Error(`unknown chat menu item: ${id}`);
    }
  };

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        style={{ padding: space.sm }}
        accessibilityRole="button"
        accessibilityLabel="More"
      >
        <MoreHorizontal size={22} color={colors.ink} />
      </Pressable>
      <AnchoredMenu
        visible={open}
        items={items}
        onSelect={onSelect}
        onDismiss={() => setOpen(false)}
      />
      {wakeOpen ? <WakeSheet chatId={chatId} onClose={() => setWakeOpen(false)} /> : null}
    </>
  );
}
