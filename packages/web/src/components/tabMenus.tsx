// The two menus of a tab row: the + menu (what can be opened here) and a tab's own
// right-click menu.
import { useMemo, type JSX } from 'react';
import { Columns2, ExternalLink, FilePlus, Pencil, PanelTopClose, Rows2 } from 'lucide-react';
import { heirOf } from '../model/close.js';
import { SPECIAL_THREAD_IDS, stripMarkdown } from '@patch/wire';
import { TAB_KINDS } from '../layout/tabKinds.js';
import { newChatPath } from '../lib/newChat.js';
import { openPath, openRef } from '../lib/open.js';
import { chatIdOf, activeTab } from '../model/select.js';
import type { Ref, Tab, Workspace } from '../model/types.js';
import { parentOf, useChatRow, useChatStore, useExperimental } from '@patch/client';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useFilesUiStore } from '../files/filesUiStore.js';
import { usePads } from '../lib/pads.js';
import { deriveChatTitle } from '../lib/chatTitle.js';
import { renameChat } from './chatActions.js';
import type { ContextMenuItem } from './ContextMenu.js';
import { CloseIcon, NewGroupIcon } from './icons.js';

const chatTitle = (chatId: string, name: string | null | undefined): string =>
  chatId === SPECIAL_THREAD_IDS.manager ? 'Manager' : stripMarkdown(deriveChatTitle(name ?? null));

const iconOf = (ref: Ref): JSX.Element => {
  const Icon = TAB_KINDS[ref.kind].icon;
  return <Icon size={16} aria-hidden />;
};

/** The folder `ref` is in: a file's own, a chat's; none for a page. */
function placeOf(ref: Ref): { hostId: string; folder: string } | undefined {
  if (ref.kind === 'file') return { hostId: ref.hostId, folder: parentOf(ref.path) };
  const chat = useChatStore.getState().chats[chatIdOf(ref) ?? ''];
  return chat?.hostId ? { hostId: chat.hostId, folder: chat.folder } : undefined;
}

/**
 * The + menu: a new chat or file, the active tab's chat's things (its tools, artifacts and
 * Pads), then the app's pages. Everything is added as a tab of the workspace the + belongs to;
 * searching filters across both.
 */
export function useNewTabItems(workspace: Workspace, open: boolean): ContextMenuItem[] {
  const active = activeTab(workspace).ref;
  const chatId = chatIdOf(active);
  const chatName = useChatRow(chatId ?? '')?.name;
  const timeline = useChatStore((s) => (chatId ? s.timelines[chatId] : undefined));
  const pads = usePads();
  const terminalOn = useExperimental('experimentalTerminal');
  const inboxOn = useExperimental('experimentalInbox');
  return useMemo(() => {
    if (!open) return [];
    const entry = (id: string, label: string, ref: Ref, section: string): ContextMenuItem => ({
      id,
      label,
      icon: iconOf(ref),
      run: () => openRef(ref, 'add'),
      section,
    });
    const out: ContextMenuItem[] = [
      {
        id: 'new-draft',
        label: 'New chat',
        icon: iconOf({ kind: 'newChat' }),
        run: () => openPath(newChatPath(), 'add'),
      },
      {
        id: 'new-file',
        label: 'New file',
        icon: <FilePlus size={16} aria-hidden />,
        run: () => {
          const place = placeOf(active);
          useFilesUiStore.getState().askNewFile({ intent: 'add', ...(place && { place }) });
        },
      },
    ];
    if (chatId !== null) {
      const here = chatTitle(chatId, chatName);
      out.push(
        entry('new-chat', 'Chat', { kind: 'chat', chatId }, here),
        ...(terminalOn
          ? [entry('new-terminal', 'Terminal', { kind: 'terminal', chatId }, here)]
          : []),
        entry('new-browser', 'Browser', { kind: 'browser', chatId }, here),
      );
      const seen = new Set<string>();
      for (const e of timeline ?? []) {
        // Pads have their own entries below, and a view lives on its card.
        if (e.artifactRef?.kind !== 'artifact' || seen.has(e.artifactRef.artifactId)) continue;
        seen.add(e.artifactRef.artifactId);
        out.push(
          entry(
            `new-artifact-${e.artifactRef.artifactId}`,
            e.artifactTitle ?? 'Artifact',
            e.artifactRef,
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
    out.push(
      ...(inboxOn ? [entry('new-inbox', 'Inbox', { kind: 'inbox' }, 'Pages')] : []),
      entry('new-pads', 'Pads', { kind: 'pads' }, 'Pages'),
      entry('new-artifacts', 'Artifacts', { kind: 'artifacts' }, 'Pages'),
      entry('new-jobs', 'Jobs', { kind: 'jobs' }, 'Pages'),
      entry('new-settings', 'Settings', { kind: 'settings' }, 'Pages'),
    );
    return out;
  }, [open, active, chatId, chatName, timeline, pads, terminalOn, inboxOn]);
}

/** A tab's right-click menu: Rename (a chat), the splits, a group or window of its own, and closing. */
export function tabMenuItems(tab: Tab, workspace: Workspace): ContextMenuItem[] {
  const ref = tab.ref;
  const layout = useLayoutStore.getState();
  const subject = tab === workspace.tabs[0];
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
      id: 'split-right',
      label: 'Split right',
      icon: <Columns2 size={14} aria-hidden />,
      run: () => layout.splitTab(tab.id, 'right'),
    },
    {
      id: 'split-down',
      label: 'Split down',
      icon: <Rows2 size={14} aria-hidden />,
      run: () => layout.splitTab(tab.id, 'bottom'),
    },
    ...(subject
      ? []
      : [
          {
            id: 'new-group',
            label: 'Move to new group',
            icon: <NewGroupIcon size={14} />,
            run: () => layout.moveToNewGroup(tab.id),
          },
        ]),
    {
      id: 'new-window',
      label: 'Open in new window',
      icon: <ExternalLink size={14} aria-hidden />,
      run: () => openRef(ref, 'window'),
    },
    {
      id: 'close',
      label: subject && !heirOf(layout, workspace) ? 'Close group' : 'Close tab',
      icon: <CloseIcon size={14} />,
      run: () => layout.closeTab(tab.id),
    },
    ...(workspace.tabs.some((t) => t !== tab && t !== workspace.tabs[0])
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
