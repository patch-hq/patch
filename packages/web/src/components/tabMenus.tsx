// The two menus of a tab row: the + menu (what can be opened here) and a tab's own
// right-click menu.
import { useMemo, type JSX } from 'react';
import { ExternalLink, Pencil, PanelTopClose } from 'lucide-react';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { TAB_KINDS } from '../layout/tabKinds.js';
import { openRef } from '../lib/open.js';
import { chatIdOf, activeTab } from '../model/select.js';
import { current } from '../model/tab.js';
import type { Group, Ref, Tab } from '../model/types.js';
import { useChatStore } from '../stores/chatStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { usePadsStore } from '../stores/padsStore.js';
import { useExperimental } from '../stores/preferencesStore.js';
import { deriveChatTitle } from '../lib/chatTitle.js';
import { stripMarkdown } from '../lib/stripMarkdown.js';
import { renameChat } from './chatActions.js';
import { ChatStatusBadge } from './ChatStatusBadge.js';
import type { ContextMenuItem } from './ContextMenu.js';
import { CloseIcon } from './icons.js';

const chatTitle = (chatId: string, name: string | null | undefined): string =>
  chatId === SPECIAL_THREAD_IDS.manager ? 'Manager' : stripMarkdown(deriveChatTitle(name ?? null));

const iconOf = (ref: Ref): JSX.Element => {
  const Icon = TAB_KINDS[ref.kind].icon;
  return <Icon size={16} aria-hidden />;
};

/**
 * The + menu: the active tab's chat's things (its tools, artifacts and Pads), then
 * the other chats, then the app's pages. Everything opens as a new tab in the
 * group the + belongs to; searching filters across all three.
 */
export function useNewTabItems(group: Group, open: boolean): ContextMenuItem[] {
  const active = activeTab(group);
  const chatId = active ? chatIdOf(current(active)) : null;
  const chats = useChatStore((s) => s.chats);
  const timeline = useChatStore((s) => (chatId ? s.timelines[chatId] : undefined));
  const pads = usePadsStore((s) => s.pads);
  const terminalOn = useExperimental('experimentalTerminal');
  const filesOn = useExperimental('experimentalFiles');
  const inboxOn = useExperimental('experimentalInbox');
  const waitingOn = useExperimental('experimentalWaiting');
  const triageOn = useExperimental('experimentalTriage');
  return useMemo(() => {
    if (!open) return [];
    const entry = (id: string, label: string, ref: Ref, section: string): ContextMenuItem => ({
      id,
      label,
      icon: iconOf(ref),
      run: () => openRef(ref, 'tab'),
      section,
    });
    const out: ContextMenuItem[] = [];
    if (chatId !== null) {
      const here = chatTitle(chatId, chats[chatId]?.name);
      out.push(
        entry('new-chat', 'Chat', { kind: 'chat', chatId }, here),
        ...(terminalOn
          ? [entry('new-terminal', 'Terminal', { kind: 'terminal', chatId }, here)]
          : []),
        ...(filesOn ? [entry('new-files', 'Files', { kind: 'files', chatId }, here)] : []),
        entry('new-browser', 'Browser', { kind: 'browser', chatId }, here),
      );
      const seen = new Set<string>();
      for (const e of timeline ?? []) {
        if (e.kind !== 'artifact' || !e.artifactId || !e.artifactUrl || seen.has(e.artifactId)) {
          continue;
        }
        seen.add(e.artifactId);
        // A Pad card is an artifact whose url is the Pad's own route; the Pads list covers it.
        if (/^\/pads\//.test(e.artifactUrl)) continue;
        out.push(
          entry(
            `new-artifact-${e.artifactId}`,
            e.artifactTitle ?? 'Artifact',
            { kind: 'artifact', chatId, artifactId: e.artifactId },
            here,
          ),
        );
      }
      for (const pad of pads ?? []) {
        if (pad.chatId === chatId) {
          out.push(entry(`new-pad-${pad.id}`, pad.name, { kind: 'pad', padId: pad.id }, here));
        }
      }
    }
    const others = Object.values(chats)
      .filter((r) => r.chatId !== chatId && r.status === 'active' && r.hidden !== true)
      .sort((a, b) => b.lastUpdated - a.lastUpdated);
    for (const r of others) {
      out.push({
        id: `chat-${r.chatId}`,
        label: chatTitle(r.chatId, r.name),
        icon: <ChatStatusBadge row={r} />,
        run: () => openRef({ kind: 'chat', chatId: r.chatId }, 'here'),
        section: 'Chats',
      });
    }
    out.push(
      ...(triageOn ? [entry('new-triage', 'Triage', { kind: 'triage' }, 'Pages')] : []),
      ...(waitingOn ? [entry('new-waiting', 'Waiting', { kind: 'waiting' }, 'Pages')] : []),
      ...(inboxOn ? [entry('new-inbox', 'Inbox', { kind: 'inbox' }, 'Pages')] : []),
      entry('new-pads', 'Pads', { kind: 'pads' }, 'Pages'),
      entry('new-jobs', 'Jobs', { kind: 'jobs' }, 'Pages'),
      entry('new-settings', 'Settings', { kind: 'settings' }, 'Pages'),
    );
    return out;
  }, [open, chatId, chats, timeline, pads, terminalOn, filesOn, triageOn, waitingOn, inboxOn]);
}

/** A tab's right-click menu: Rename (a chat), Open in new window, Close tab, Close other tabs. */
export function tabMenuItems(tab: Tab, group: Group): ContextMenuItem[] {
  const ref = current(tab);
  const layout = useLayoutStore.getState();
  return [
    ...(ref.kind === 'chat' && ref.chatId !== SPECIAL_THREAD_IDS.manager
      ? [
          {
            id: 'rename',
            label: 'Rename',
            icon: <Pencil size={14} aria-hidden />,
            run: () => void renameChat(ref.chatId),
          },
        ]
      : []),
    {
      id: 'new-window',
      label: 'Open in new window',
      icon: <ExternalLink size={14} aria-hidden />,
      run: () => openRef(ref, 'window'),
    },
    {
      id: 'close',
      label: 'Close tab',
      icon: <CloseIcon size={14} />,
      run: () => layout.closeTab(tab.id),
    },
    ...(group.tabs.length > 1
      ? [
          {
            id: 'close-others',
            label: 'Close other tabs',
            icon: <PanelTopClose size={14} aria-hidden />,
            run: () => layout.closeOthers(tab.id),
          },
        ]
      : []),
  ];
}
