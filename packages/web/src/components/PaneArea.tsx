// PaneArea — the VS Code-style pane/tab layout of the main area (spec/14 §
// Panes and tabs). Recursively renders the `layoutStore` tree: a split node
// becomes a row/column of resizable children, a leaf node becomes a tab bar
// plus whatever its active tab is showing.
//
// Stage 1 (spec/14 § Panes and tabs): the only tab kind is a chat. Files,
// terminals and pages join as later stages extend `TabDescriptor`
// (`stores/layoutStore.ts`) and the `TabContent` switch below.

import {
  Fragment,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import type {
  DragEvent as ReactDragEvent,
  JSX,
  MouseEvent as ReactMouseEvent,
  ReactNode,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { newChatPath } from '../lib/newChat.js';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/rest.js';
import { ArtifactPane } from './ArtifactPane.js';
import {
  Copy,
  LayoutTemplate,
  ExternalLink,
  Files,
  Globe,
  FolderTree,
  PanelRightOpen,
  Settings as SettingsIcon,
  TerminalSquare,
  Layers,
  Plus,
} from 'lucide-react';
import {
  GROUP_COLOURS,
  MIN_GROUP_WIDTH_PX,
  findPane,
  firstLeaf,
  isTabDirty,
  isTabWindow,
  lastClosedChatId,
  showsOnlyChatlessPages,
  takeEmptiedByClose,
  useLayoutStore,
  type Group,
  type LeafPane,
  type PaneNode,
  type SplitEdge,
  type Tab,
  type TabDescriptor,
} from '../stores/layoutStore.js';
import { useChatStore } from '../stores/chatStore.js';
import { duplicateChat } from '../lib/duplicateChat.js';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import type { ChatRow } from '../stores/types.js';
import { deriveChatTitle } from '../lib/chatTitle.js';
import { stripMarkdown } from '../lib/stripMarkdown.js';
import { StatusBadge } from './StatusBadge.js';
import { ChatHeader } from './ChatHeader.js';
import { GroupHeaderContext } from '../lib/groupHeaderContext.js';
import { useChatBadge } from './ChatStatusBadge.js';
import { openTabInNewWindow } from '../lib/newWindow.js';
import { CloseIcon } from './icons.js';
import { shortcutTitle, useActionGlyphs } from '../lib/shortcuts.js';
import { ChatRoute } from '../routes/ChatRoute.js';
import { SideThreadsPanel } from './SideThreadsPanel.js';
import { FileEditorTab } from './FileEditorTab.js';
import {
  useExperimental,
  useExperimentalInbox,
  useExperimentalTriage,
} from '../stores/preferencesStore.js';
import { FilesPage } from './FilesPage.js';
import { HostFilesPage } from './HostFilesPage.js';
import { JobsListTab } from '../routes/jobs/list/JobsListTab.js';
import { JobEditorTab } from '../routes/jobs/editor/JobEditorTab.js';
import { JobRunsTab } from '../routes/jobs/runs/JobRunsTab.js';
import { JobPromptTab } from '../routes/jobs/prompt/JobPromptTab.js';
import { JobSequenceTab } from '../routes/jobs/sequence/JobSequenceTab.js';
import { SettingsRoute } from '../routes/SettingsRoute.js';
import { TerminalPanel } from './TerminalPanel.js';
import { BrowserView } from './BrowserView.js';
import { TriagePage } from './TriagePage.js';
import { InboxPage } from './InboxPage.js';
import { PadsPage } from './PadsPage.js';
import { PadPane } from './PadPane.js';
import { NewPadPage } from './NewPadPage.js';
import type { PatchWs } from '../api/ws.js';
import { useContextMenu, ContextMenu, type ContextMenuItem } from './ContextMenu.js';
import {
  CHAT_DRAG_TYPE,
  TAB_DRAG_TYPE,
  acceptsTabDrop,
  beginTabDrag,
  useDragKind,
} from '../lib/dragState.js';
import { usePadsStore } from '../stores/padsStore.js';

interface DragPayload {
  paneId: string;
  tabId: string;
}

function readDragPayload(e: { dataTransfer: DataTransfer | null }): DragPayload | null {
  const raw = e.dataTransfer?.getData(TAB_DRAG_TYPE);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as DragPayload).paneId === 'string' &&
      typeof (parsed as DragPayload).tabId === 'string'
    ) {
      return parsed as DragPayload;
    }
  } catch {
    /* not a tab drag */
  }
  return null;
}

/** A chat's own summarised name (spec/14 § Sidebar), or `Manager` for the
 *  special thread, matching the sidebar's own rule. */
function chatTitle(chatId: string, name: string | null | undefined): string {
  if (chatId === SPECIAL_THREAD_IDS.manager) return 'Manager';
  return stripMarkdown(deriveChatTitle(name ?? null));
}

/** The chat a tab is about, if any — whose row drives the tab's title and badge. */
function tabChatId(d: TabDescriptor): string | null {
  return d.kind === 'chat' || d.kind === 'terminal' || d.kind === 'file'
    ? d.chatId
    : d.kind === 'page' && d.page === 'files'
      ? d.chatId
      : null;
}

/** A tab's display title — per kind (spec/14 § Panes and tabs). `jobs` is the
 *  `['jobs']` cache `JobsRoute`/`JobEditorRoute` already populate, read only
 *  for a job tab's name. */
function tabTitle(
  tab: Tab,
  chatName: string | null | undefined,
  jobs: { jobs: { id: string; name: string }[] } | undefined,
  padName?: string,
  artifactTitle?: string,
): string {
  const d = tab.descriptor;
  switch (d.kind) {
    case 'chat':
      // A detached window has no header to name the chat.
      return isTabWindow() ? chatTitle(d.chatId, chatName) : 'Chat';
    case 'terminal':
      return `Terminal — ${chatTitle(d.chatId, chatName)}`;
    case 'browser':
      return `Browser — ${chatTitle(d.chatId, chatName)}`;
    case 'file':
      return d.path.includes('/') ? d.path.slice(d.path.lastIndexOf('/') + 1) : d.path;
    case 'page':
      switch (d.page) {
        case 'jobs':
          return 'Jobs';
        case 'job': {
          if (d.jobId === 'new') return 'New job';
          return jobs?.jobs.find((j) => j.id === d.jobId)?.name ?? 'Job';
        }
        case 'job-runs':
          return jobs?.jobs.find((j) => j.id === d.jobId)?.name ?? 'Job';
        case 'job-prompt':
          return `Prompt — ${jobs?.jobs.find((j) => j.id === d.jobId)?.name ?? 'Job'}`;
        case 'sequence':
          return `Sequence — ${jobs?.jobs.find((j) => j.id === d.headId)?.name ?? 'Job'}`;
        case 'settings':
          return 'Settings';
        case 'files':
          return `Files — ${chatTitle(d.chatId, chatName)}`;
        case 'host-files':
          return 'Files';
        case 'pads':
          return 'Pads';
        case 'triage':
          return 'Triage';
        case 'inbox':
          return 'Inbox';
        case 'pad':
          return padName ?? 'Pad';
        case 'new-pad':
          return 'New Pad';
        case 'artifact':
          return artifactTitle ?? 'Artifact';
      }
  }
}

/**
 * A group with no chat is showing a page (Settings, Jobs, Pads…): its header
 * names the page in front, as that page's tab does. Only a group with nothing
 * in it at all is empty.
 */
export function pageGroupTitle(group: Group): string {
  const pane = findPane(group.root, group.activePaneId);
  const tab = pane?.type === 'leaf' ? pane.tabs.find((t) => t.id === pane.activeTabId) : undefined;
  return tab ? tabTitle(tab, undefined, undefined) : 'Empty group';
}

/** Icon for a tab's kind (spec/14 § Panes and tabs) — a chat tab draws its
 *  status badge instead (see `TabBar`), so this never covers that case. */
function tabIcon(d: TabDescriptor): JSX.Element | null {
  switch (d.kind) {
    case 'chat':
      return null;
    case 'terminal':
      return <TerminalSquare size={16} aria-hidden />;
    case 'browser':
      return <Globe size={16} aria-hidden />;
    case 'file':
      return <Files size={16} aria-hidden />;
    case 'page':
      switch (d.page) {
        case 'jobs':
        case 'job':
        case 'job-runs':
        case 'job-prompt':
        case 'sequence':
          return <FolderTree size={16} aria-hidden />;
        case 'settings':
          return <SettingsIcon size={16} aria-hidden />;
        case 'files':
        case 'host-files':
          return <Files size={16} aria-hidden />;
        case 'triage':
        case 'inbox':
        case 'pads':
        case 'pad':
        case 'new-pad':
          return <Layers size={16} aria-hidden />;
        case 'artifact':
          return <LayoutTemplate size={16} aria-hidden />;
      }
  }
}

// Tab content is mounted ONCE per tab, in `PaneArea`, into a detached host
// element that belongs to the tab. The pane it is shown in only adopts that
// element into its content slot. Moving a tab to another pane or splitting it
// out therefore moves a DOM node instead of unmounting and remounting the
// content, so a chat, terminal or editor keeps its state.
const tabHostEls = new Map<string, HTMLElement>();
const tabHostUsers = new Map<HTMLElement, number>();

function tabHostEl(tabId: string): HTMLElement {
  let el = tabHostEls.get(tabId);
  if (!el) {
    el = document.createElement('div');
    el.className = 'tab-host';
    el.style.display = 'contents';
    tabHostEls.set(tabId, el);
  }
  return el;
}

function activeLeafTabs(node: PaneNode, out: { pane: LeafPane; tab: Tab }[] = []) {
  if (node.type === 'leaf') {
    const tab = node.tabs.find((t) => t.id === node.activeTabId);
    if (tab) out.push({ pane: node, tab });
  } else {
    for (const c of node.children) activeLeafTabs(c.pane, out);
  }
  return out;
}

function HostedTab({
  tab,
  hostKey,
  focused,
  ws,
}: {
  tab: Tab;
  /** `groupId:tabId` — the same tab can be open in two groups at once. */
  hostKey: string;
  focused: boolean;
  ws: PatchWs | null;
}): JSX.Element {
  const el = tabHostEl(hostKey);
  useLayoutEffect(() => {
    tabHostUsers.set(el, (tabHostUsers.get(el) ?? 0) + 1);
    return () => {
      tabHostUsers.set(el, (tabHostUsers.get(el) ?? 1) - 1);
      // Deferred so StrictMode's simulated unmount/remount, which runs in the
      // same task, doesn't tear down the host the portal is still rendering into.
      // Counted per element, not per instance: a PaneArea that remounts (a route
      // change) hands the same host to a new HostedTab before this runs.
      queueMicrotask(() => {
        if ((tabHostUsers.get(el) ?? 0) > 0) return;
        tabHostUsers.delete(el);
        el.remove();
        if (tabHostEls.get(hostKey) === el) tabHostEls.delete(hostKey);
      });
    };
  }, [el, hostKey]);
  return createPortal(<TabContent tab={tab} focused={focused} ws={ws} />, el);
}

/** Which group a pane is being drawn in. */
interface GroupView {
  group: Group;
  /** The group has the user's focus. */
  focused: boolean;
}
const GroupCtx = createContext<GroupView | null>(null);

function useGroupView(): GroupView {
  const v = useContext(GroupCtx);
  if (!v) throw new Error('pane rendered outside a group');
  return v;
}

/** Colour slot (1..GROUP_COLOURS) of the group at `index` — the sidebar's
 *  number chip and the group card share it. */
export function groupColourClass(index: number): string {
  return `g${(index % GROUP_COLOURS) + 1}`;
}

export function PaneArea({ ws }: { ws: PatchWs | null }): JSX.Element {
  const groups = useLayoutStore((s) => s.groups);
  const focusedGroupId = useLayoutStore((s) => s.focusedGroupId);
  const resizeGroups = useLayoutStore((s) => s.resizeGroups);
  const rowRef = useRef<HTMLDivElement>(null);
  const [rowWidth, setRowWidth] = useState(0);
  useLayoutEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    const measure = (): void => setRowWidth(el.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // When the row cannot give every group its minimum width, only the focused
  // group is shown; the rest stay reachable from their sidebar numbers
  // (spec/14 § Groups). Before the first measure everything is shown.
  const fits = rowWidth === 0 || groups.length * MIN_GROUP_WIDTH_PX <= rowWidth;
  const visible = fits ? groups : groups.filter((g) => g.id === focusedGroupId);
  const cards = groups.length > 1;
  const minFraction = rowWidth > 0 ? MIN_GROUP_WIDTH_PX / rowWidth : 0;
  // While a tab or a chat row is being dragged, the gaps between groups (and
  // after the last) become drop targets for a new group (spec/14 § Groups).
  const dragging = useDragKind() !== null;
  const lastVisibleIndex = groups.indexOf(visible[visible.length - 1]!);

  return (
    <div ref={rowRef} className="group-row" data-testid="group-row">
      {visible.map((group, i) => {
        const index = groups.indexOf(group);
        const focused = group.id === focusedGroupId;
        const active = activeLeafTabs(group.root);
        return (
          <Fragment key={group.id}>
            {i > 0 ? (
              dragging ? (
                <GapDrop at={index} />
              ) : (
                <PaneDividerHandle
                  direction="row"
                  onResize={(delta) => resizeGroups(index - 1, delta, minFraction)}
                />
              )
            ) : null}
            <GroupCtx.Provider value={{ group, focused }}>
              <HeaderScope chatId={group.chatId}>
                <GroupCard
                  group={group}
                  index={index}
                  cards={cards}
                  focused={focused}
                  size={fits ? group.size : 1}
                >
                  <PaneNodeView node={group.root} ws={ws} />
                </GroupCard>
                {active.map(({ pane, tab }) => (
                  <HostedTab
                    key={`${group.id}:${tab.id}`}
                    hostKey={`${group.id}:${tab.id}`}
                    tab={tab}
                    focused={focused && pane.id === group.activePaneId}
                    ws={ws}
                  />
                ))}
              </HeaderScope>
            </GroupCtx.Provider>
          </Fragment>
        );
      })}
      {dragging ? <GapDrop at={lastVisibleIndex + 1} /> : null}
    </div>
  );
}

/** A slot between groups (or after the last) that turns a dropped tab, or a
 *  dropped sidebar chat row, into a new group at position `at`. */
function GapDrop({ at }: { at: number }): JSX.Element {
  const [hot, setHot] = useState(false);
  return (
    <div
      className={`gap-drop${hot ? ' hot' : ''}`}
      data-testid={`gap-drop-${at}`}
      onDragOver={(e) => {
        const types = e.dataTransfer?.types ?? [];
        if (!types.includes(TAB_DRAG_TYPE) && !types.includes(CHAT_DRAG_TYPE)) return;
        e.preventDefault();
        setHot(true);
      }}
      onDragLeave={() => setHot(false)}
      onDrop={(e) => {
        setHot(false);
        const tab = readDragPayload(e);
        const chatId = e.dataTransfer?.getData(CHAT_DRAG_TYPE);
        if (tab) {
          e.preventDefault();
          useLayoutStore.getState().moveTabToNewGroup(tab.paneId, tab.tabId, at);
        } else if (chatId) {
          e.preventDefault();
          useLayoutStore.getState().showChat(chatId, { newGroup: true, at });
        }
      }}
    >
      New group
    </div>
  );
}

/** Tells the chat tabs inside a group that the group card draws their chat's
 *  header — once the chat's row is loaded, since the card header needs it. */
function HeaderScope({
  chatId,
  children,
}: {
  chatId: string | null;
  children: ReactNode;
}): JSX.Element {
  const loaded = useChatStore((s) => (chatId ? s.chats[chatId] !== undefined : false));
  return (
    <GroupHeaderContext.Provider value={loaded ? chatId : null}>
      {children}
    </GroupHeaderContext.Provider>
  );
}

function GroupCard({
  group,
  index,
  cards,
  focused,
  size,
  children,
}: {
  group: Group;
  index: number;
  cards: boolean;
  focused: boolean;
  size: number;
  children: ReactNode;
}): JSX.Element {
  const focusGroup = useLayoutStore((s) => s.focusGroup);
  const closeGroup = useLayoutStore((s) => s.closeGroup);
  const chat = useChatStore((s) => (group.chatId ? s.chats[group.chatId] : undefined));
  const colour = groupColourClass(index);
  const chatDrag = useDragKind() === 'chat';
  const [chatHot, setChatHot] = useState(false);
  // Settings, Jobs and Pads belong to no chat: their tab must not sit under
  // the chat's name.
  const chatless = showsOnlyChatlessPages(group.root);
  const header =
    group.chatId !== null && chat && !chatless ? (
      <ChatHeader
        row={chat}
        group={{
          groupId: group.id,
          index,
          numbered: cards,
          onClose: cards ? () => closeGroup(group.id) : null,
        }}
      />
    ) : (group.chatId === null || chatless) && !cards ? null : (
      <header className="group-head" data-testid="group-head">
        <span className="group-name">
          {cards ? (
            <span className={`group-num ${colour}`} data-testid="group-num">
              {index + 1}
            </span>
          ) : null}
          {group.chatId === null || chatless ? null : (
            <span className="group-title" data-testid="group-title">
              {chatTitle(group.chatId, undefined)}
            </span>
          )}
        </span>
        {cards ? (
          <button
            type="button"
            className="group-close"
            aria-label="Close group"
            title="Close group"
            data-testid="group-close"
            onClick={() => closeGroup(group.id)}
          >
            <CloseIcon size={14} />
          </button>
        ) : null}
      </header>
    );
  return (
    <section
      className={`group-card group-card-framed ${colour}${focused ? ' group-card-focused' : ''}`}
      style={{ flexGrow: size, flexBasis: 0 }}
      data-testid={`group-${group.id}`}
      data-group-index={index + 1}
      data-focused={focused}
      onPointerDownCapture={() => {
        if (!focused) focusGroup(group.id);
      }}
    >
      {header}
      <div className="group-body">{children}</div>
      {chatDrag ? (
        <div
          className="gdrop"
          data-testid={`group-drop-${group.id}`}
          onDragOver={(e) => {
            if (!e.dataTransfer?.types.includes(CHAT_DRAG_TYPE)) return;
            e.preventDefault();
            setChatHot(true);
          }}
          onDragLeave={() => setChatHot(false)}
          onDrop={(e) => {
            setChatHot(false);
            const chatId = e.dataTransfer?.getData(CHAT_DRAG_TYPE);
            if (!chatId) return;
            e.preventDefault();
            useLayoutStore.getState().showChat(chatId, { groupId: group.id });
          }}
        >
          <div className={`z${chatHot ? ' hot' : ''}`}>Show here</div>
        </div>
      ) : null}
    </section>
  );
}

function PaneNodeView({ node, ws }: { node: PaneNode; ws: PatchWs | null }): JSX.Element {
  const resizeSplit = useLayoutStore((s) => s.resizeSplit);
  if (node.type === 'leaf') return <Pane pane={node} />;
  return (
    <div
      className={`pane-split pane-split-${node.direction}`}
      data-testid={`pane-split-${node.id}`}
    >
      {node.children.map((child, i) => (
        <Fragment key={child.pane.id}>
          {i > 0 ? (
            <PaneDividerHandle
              direction={node.direction}
              onResize={(delta) => resizeSplit(node.id, i - 1, delta)}
            />
          ) : null}
          <div
            className="pane-split-child"
            style={{ flexGrow: child.size, flexBasis: 0, flexShrink: 1, minWidth: 0, minHeight: 0 }}
          >
            <PaneNodeView node={child.pane} ws={ws} />
          </div>
        </Fragment>
      ))}
    </div>
  );
}

// Thin wrapper so `PaneDivider` (a shared, presentation-only component) isn't
// imported twice under two names in the same file.
import { PaneDivider as PaneDividerHandle } from './PaneDivider.js';

function Pane({ pane }: { pane: LeafPane }): JSX.Element {
  const { group, focused: groupFocused } = useGroupView();
  const setActivePane = useLayoutStore((s) => s.setActivePane);
  const moveTab = useLayoutStore((s) => s.moveTab);
  const splitWithTab = useLayoutStore((s) => s.splitWithTab);
  const moveTabToGroup = useLayoutStore((s) => s.moveTabToGroup);
  const dragKind = useDragKind();
  const offerDrop = dragKind === 'tab' && acceptsTabDrop(group.id, group.chatId);
  const focused = groupFocused && group.activePaneId === pane.id;
  const [dropEdge, setDropEdge] = useState<SplitEdge | 'center' | null>(null);
  // `onDrop` reads this REF, not the `dropEdge` state above: a native drag
  // fires `dragover` and `drop` back-to-back, synchronously, often before
  // React has re-rendered (and so re-attached `onContentDrop`'s callback)
  // off the `setDropEdge` call the LAST `dragover` made — `onDrop` would then
  // still be running the closure from the dragover before that, one zone
  // behind the one actually drawn on screen. A ref has no such lag: it is
  // written and read synchronously, outside React's render cycle, so `onDrop`
  // always sees the zone from the dragover that JUST fired. The state is kept
  // only to drive the visible highlight — `.pane-dropzone` below.
  const dropEdgeRef = useRef<SplitEdge | 'center' | null>(null);

  // NATIVE listeners, not React's: the tab's content is portalled in
  // (`HostedTab`), so a drop on it bubbles through the DOM to this pane but
  // through React to `PaneArea`, and a React `onDrop` here never heard it.
  const contentRef = useRef<HTMLDivElement>(null);
  const groupIdentity = useRef({ id: group.id, chatId: group.chatId });
  groupIdentity.current = { id: group.id, chatId: group.chatId };
  const onContentDragOver = useCallback((e: DragEvent): void => {
    if (!e.dataTransfer?.types.includes(TAB_DRAG_TYPE)) return;
    // A tab cannot be dropped into a group showing a different chat.
    if (!acceptsTabDrop(groupIdentity.current.id, groupIdentity.current.chatId)) return;
    e.preventDefault();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    const EDGE = 0.25;
    let zone: SplitEdge | 'center' = 'center';
    if (x < EDGE) zone = 'left';
    else if (x > 1 - EDGE) zone = 'right';
    else if (y < EDGE) zone = 'top';
    else if (y > 1 - EDGE) zone = 'bottom';
    dropEdgeRef.current = zone;
    setDropEdge(zone);
  }, []);

  const onContentDragLeave = useCallback((e: DragEvent): void => {
    if ((e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) return;
    dropEdgeRef.current = null;
    setDropEdge(null);
  }, []);

  const onContentDrop = useCallback(
    (e: DragEvent): void => {
      const payload = readDragPayload(e);
      const edge = dropEdgeRef.current;
      dropEdgeRef.current = null;
      setDropEdge(null);
      if (!payload) return;
      e.preventDefault();
      const own = useLayoutStore.getState().groups.find((g) => g.id === groupIdentity.current.id);
      if (!own || !findPane(own.root, payload.paneId)) {
        // Dragged in from another group showing the same chat.
        moveTabToGroup(payload.paneId, payload.tabId, pane.id, edge ?? 'center');
      } else if (edge === 'center' || edge === null) {
        moveTab(payload.paneId, payload.tabId, pane.id, pane.tabs.length);
      } else {
        splitWithTab(payload.paneId, payload.tabId, pane.id, edge);
      }
    },
    [moveTab, splitWithTab, moveTabToGroup, pane.id, pane.tabs.length],
  );
  useEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    el.addEventListener('dragover', onContentDragOver);
    el.addEventListener('dragleave', onContentDragLeave);
    el.addEventListener('drop', onContentDrop);
    return () => {
      el.removeEventListener('dragover', onContentDragOver);
      el.removeEventListener('dragleave', onContentDragLeave);
      el.removeEventListener('drop', onContentDrop);
    };
  }, [onContentDragOver, onContentDragLeave, onContentDrop]);

  const activeTab = pane.tabs.find((t) => t.id === pane.activeTabId) ?? null;
  // The header names the chat, so a pane holding only that chat needs no
  // strip. Splits (close ×) and detached windows (the titlebar) keep theirs.
  const loneChat =
    pane.tabs.length === 1 &&
    activeTab?.descriptor.kind === 'chat' &&
    group.root.type === 'leaf' &&
    !isTabWindow();
  // The pane in the window's top-left corner: its tab bar is the row the
  // desktop shell's window controls float over (spec/05 § Window chrome).
  const isOrigin = useLayoutStore(
    (s) => s.groups[0]?.id === group.id && firstLeaf(group.root).id === pane.id,
  );

  return (
    <div
      className={`pane${focused ? ' pane-focused' : ''}${isOrigin ? ' pane-origin' : ''}`}
      data-testid={`pane-${pane.id}`}
      onPointerDownCapture={() => {
        if (!focused) setActivePane(pane.id);
      }}
    >
      {loneChat ? null : <TabBar pane={pane} focused={focused} />}
      <div ref={contentRef} className="pane-content" data-testid={`pane-content-${pane.id}`}>
        {offerDrop ? (
          <div className="pane-droptargets" data-testid="pane-droptargets" aria-hidden>
            {(['left', 'right', 'top', 'bottom', 'center'] as const).map((zone) => (
              <div
                key={zone}
                className={`pane-dz pane-dz-${zone}${dropEdge === zone ? ' hot' : ''}`}
                data-testid={dropEdge === zone ? 'pane-dropzone' : `pane-dz-${zone}`}
                data-zone={zone}
              >
                {zone === 'center' ? 'Add as tab' : `Split ${zone}`}
              </div>
            ))}
          </div>
        ) : null}
        {activeTab ? <TabSlot tabId={`${group.id}:${activeTab.id}`} /> : <LeaveEmptyGroup />}
      </div>
    </div>
  );
}

/** A lone group with nothing in it is never left on screen (spec/14 § Panes and
 *  tabs): show the most recent other active chat, else the new-chat screen. */
function LeaveEmptyGroup(): JSX.Element | null {
  const navigate = useNavigate();
  useEffect(() => {
    // Mounted empty without a close (a route about to open its own tab): leave it be.
    if (!takeEmptiedByClose()) return;
    const recent = Object.values(useChatStore.getState().chats)
      .filter((c) => c.status !== 'archived' && c.chatId !== lastClosedChatId())
      .sort((a, b) => b.lastUpdated - a.lastUpdated)[0];
    navigate(recent ? `/chats/${recent.chatId}` : newChatPath());
  }, [navigate]);
  return null;
}

/** Adopts the tab's persistent host element (see `HostedTab`) into this pane. */
function TabSlot({ tabId }: { tabId: string }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const slot = ref.current;
    const host = tabHostEl(tabId);
    // Moving an element out of the document drops focus inside it: never re-append
    // one that is already here, and give the cursor back when it really moves panes.
    if (!slot || host.parentElement === slot) return;
    const focused = document.activeElement;
    slot.appendChild(host);
    if (
      focused instanceof HTMLElement &&
      focused !== document.activeElement &&
      host.contains(focused)
    ) {
      focused.focus({ preventScroll: true });
    }
  }, [tabId]);
  return <div ref={ref} className="tab-slot" style={{ display: 'contents' }} />;
}

function TabContent({
  tab,
  focused,
  ws,
}: {
  tab: Tab;
  focused: boolean;
  ws: PatchWs | null;
}): JSX.Element {
  const clearPendingSeq = useLayoutStore((s) => s.clearPendingSeq);
  const d = tab.descriptor;
  switch (d.kind) {
    case 'chat':
      return (
        <div className="chat-tab-host">
          <ChatRoute
            ws={ws}
            chatId={d.chatId}
            focused={focused}
            initialSeq={tab.pendingSeq ?? null}
            onSeqConsumed={() => clearPendingSeq(tab.id)}
          />
          <SideThreadsPanel hostChatId={d.chatId} />
        </div>
      );
    case 'terminal': {
      const folder = useChatStore.getState().chats[d.chatId]?.folder ?? '';
      return <TerminalPanel chatId={d.chatId} folder={folder} ws={ws} focused={focused} />;
    }
    case 'file':
      return (
        <FileEditorTab chatId={d.chatId} path={d.path} tabId={tab.id} focused={focused} ws={ws} />
      );
    case 'browser':
      return <BrowserView chatId={d.chatId} layout="pane" />;
    case 'page':
      switch (d.page) {
        case 'jobs':
          return <JobsListTab />;
        case 'job':
          return <JobEditorTab jobId={d.jobId} />;
        case 'job-runs':
          return <JobRunsTab jobId={d.jobId} />;
        case 'job-prompt':
          return <JobPromptTab jobId={d.jobId} />;
        case 'sequence':
          return <JobSequenceTab headId={d.headId} />;
        case 'settings':
          return <SettingsRoute />;
        case 'files':
          return <FilesPage chatId={d.chatId} />;
        case 'host-files':
          return <HostFilesPage ws={ws} />;
        case 'pads':
          return <PadsPage />;
        case 'triage':
          return <TriagePage ws={ws} />;
        case 'inbox':
          return <InboxPage />;
        case 'pad':
          return <PadPane padId={d.padId} />;
        case 'new-pad':
          return <NewPadPage chatId={d.chatId} />;
        case 'artifact':
          return <ArtifactPane chatId={d.chatId} artifactId={d.artifactId} url={d.url} />;
      }
  }
}

function TabBar({ pane, focused }: { pane: LeafPane; focused: boolean }): JSX.Element {
  const setActiveTab = useLayoutStore((s) => s.setActiveTab);
  const setActivePane = useLayoutStore((s) => s.setActivePane);
  const closeTab = useLayoutStore((s) => s.closeTab);
  const closePane = useLayoutStore((s) => s.closePane);
  const { group } = useGroupView();
  const multiplePanes = group.root.type === 'split';
  const moveTabToGroup = useLayoutStore((s) => s.moveTabToGroup);
  /** The tab arrived from another group showing the same chat. */
  const fromOtherGroup = (paneId: string): boolean => !findPane(group.root, paneId);
  const reorderTab = useLayoutStore((s) => s.reorderTab);
  const moveTab = useLayoutStore((s) => s.moveTab);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const menu = useContextMenu();
  const newMenu = useContextMenu();
  const [menuTab, setMenuTab] = useState<Tab | null>(null);
  // This bar's own pane, so a tab opened from its + lands here, not in the focused pane.
  const newItems = useNewTabItems(group, newMenu.anchor !== null, pane.id);

  return (
    <div
      className="pane-tab-bar"
      role="tablist"
      aria-label="Tabs"
      data-testid={`tab-bar-${pane.id}`}
    >
      {pane.tabs.map((tab) => (
        <PaneTab
          key={tab.id}
          tab={tab}
          active={tab.id === pane.activeTabId}
          dragOver={dragOverId === tab.id}
          onActivate={() => {
            setActivePane(pane.id);
            setActiveTab(pane.id, tab.id);
          }}
          onClose={() => closeTab(pane.id, tab.id)}
          onContextMenu={(e) => {
            setMenuTab(tab);
            menu.openAt(e);
          }}
          onDragStart={(e) => {
            e.dataTransfer.setData(
              TAB_DRAG_TYPE,
              JSON.stringify({ paneId: pane.id, tabId: tab.id }),
            );
            e.dataTransfer.effectAllowed = 'move';
            beginTabDrag(group.id, group.chatId);
          }}
          onDragOver={(e) => {
            if (!e.dataTransfer?.types.includes(TAB_DRAG_TYPE)) return;
            if (!acceptsTabDrop(group.id, group.chatId)) return;
            e.preventDefault();
            setDragOverId(tab.id);
          }}
          onDragLeave={() => setDragOverId((cur) => (cur === tab.id ? null : cur))}
          onDrop={(e) => {
            const payload = readDragPayload(e);
            setDragOverId(null);
            if (!payload) return;
            e.preventDefault();
            if (fromOtherGroup(payload.paneId)) {
              moveTabToGroup(payload.paneId, payload.tabId, pane.id, 'center');
              return;
            }
            const rect = e.currentTarget.getBoundingClientRect();
            const before = e.clientX < rect.left + rect.width / 2;
            const targetIndex = pane.tabs.findIndex((t) => t.id === tab.id);
            // The gap the pointer is over, counted in the bar as it stands.
            const gap = before ? targetIndex : targetIndex + 1;
            if (payload.paneId === pane.id) {
              // `reorderTab` takes the tab's FINAL index, after it has left
              // its old slot — a tab moving right sees every index drop by one.
              const from = pane.tabs.findIndex((t) => t.id === payload.tabId);
              reorderTab(pane.id, payload.tabId, from !== -1 && from < gap ? gap - 1 : gap);
            } else moveTab(payload.paneId, payload.tabId, pane.id, gap);
          }}
          onDragEnd={(e) => {
            setDragOverId(null);
            // Released over nothing that accepts a tab, outside the window:
            // the tab leaves for a window of its own (spec/14 § Panes and tabs).
            const outside =
              e.clientX < 0 ||
              e.clientY < 0 ||
              e.clientX > window.innerWidth ||
              e.clientY > window.innerHeight;
            if (e.dataTransfer.dropEffect === 'none' && outside) {
              openTabInNewWindow(tab.descriptor);
              closeTab(pane.id, tab.id);
            }
          }}
        />
      ))}
      {/* Trailing drop catch-all: dropping past the last tab appends there,
          without needing to land exactly on a tab. */}
      <div
        className={`pane-tab-bar-fill${focused ? ' focused' : ''}`}
        data-testid={`tab-bar-fill-${pane.id}`}
        onDragOver={(e) => {
          if (!e.dataTransfer?.types.includes(TAB_DRAG_TYPE)) return;
          if (!acceptsTabDrop(group.id, group.chatId)) return;
          e.preventDefault();
        }}
        onDrop={(e) => {
          const payload = readDragPayload(e);
          if (!payload) return;
          e.preventDefault();
          if (fromOtherGroup(payload.paneId)) {
            moveTabToGroup(payload.paneId, payload.tabId, pane.id, 'center');
          } else if (payload.paneId === pane.id)
            reorderTab(pane.id, payload.tabId, pane.tabs.length);
          else moveTab(payload.paneId, payload.tabId, pane.id, pane.tabs.length);
        }}
      />
      <button
        type="button"
        className="pane-tab-new"
        aria-label="New tab"
        title="New tab"
        data-testid={`tab-new-${pane.id}`}
        onClick={(e) => {
          setActivePane(pane.id);
          setMenuTab(null);
          // The menu lists this chat's Pads; make sure the list is current.
          void usePadsStore.getState().refresh();
          newMenu.openAt(e);
        }}
      >
        <Plus size={16} aria-hidden />
      </button>
      <ContextMenu
        anchor={newMenu.anchor}
        items={newItems}
        onClose={newMenu.close}
        label="New tab"
        testId={`tab-new-menu-${pane.id}`}
        searchPlaceholder="Open…"
      />
      {multiplePanes && (
        <button
          type="button"
          className="pane-tab-close pane-close"
          aria-label="Close pane"
          data-testid={`pane-close-${pane.id}`}
          onClick={() => closePane(pane.id)}
        >
          ×
        </button>
      )}
      <ContextMenu
        anchor={menu.anchor}
        items={menuTab ? tabContextItems(menuTab, pane, group) : []}
        onClose={() => {
          menu.close();
          setMenuTab(null);
        }}
        label="Tab actions"
        testId={`tab-menu-${pane.id}`}
      />
    </div>
  );
}

interface PaneTabProps {
  tab: Tab;
  active: boolean;
  dragOver: boolean;
  onActivate: () => void;
  onClose: () => void;
  onContextMenu: (e: ReactMouseEvent) => void;
  onDragStart: (e: ReactDragEvent<HTMLDivElement>) => void;
  onDragOver: (e: ReactDragEvent<HTMLDivElement>) => void;
  onDragLeave: () => void;
  onDrop: (e: ReactDragEvent<HTMLDivElement>) => void;
  onDragEnd: (e: ReactDragEvent<HTMLDivElement>) => void;
}

/** One tab. Subscribes to its own chat's row and the jobs cache so the title
 *  and status badge stay live — they are read where they render, never from a
 *  one-off `getState()` that would freeze them at the last unrelated render. */
function PaneTab({ tab, active, dragOver, ...on }: PaneTabProps): JSX.Element {
  const closeTabGlyphs = useActionGlyphs('closeTab');
  const chatId = tabChatId(tab.descriptor);
  const row = useChatStore((s) => (chatId ? s.chats[chatId] : undefined));
  const isJob =
    tab.descriptor.kind === 'page' &&
    ['job', 'job-runs', 'job-prompt', 'sequence'].includes(tab.descriptor.page);
  const { data: jobs } = useQuery({
    queryKey: ['jobs'],
    queryFn: () => api.listJobs() as Promise<{ jobs: { id: string; name: string }[] }>,
    enabled: isJob,
  });
  const chatBadge = useChatBadge(row);
  const badge = tab.descriptor.kind === 'chat' ? chatBadge : null;
  const padId =
    tab.descriptor.kind === 'page' && tab.descriptor.page === 'pad' ? tab.descriptor.padId : null;
  const { data: pad } = useQuery({
    queryKey: ['pad', padId],
    queryFn: () => api.getPad(padId as string),
    enabled: padId !== null,
  });
  const artifactTitle = useChatStore((st) => {
    const d = tab.descriptor;
    if (d.kind !== 'page' || d.page !== 'artifact') return undefined;
    return st.timelines[d.chatId]?.find(
      (e) => e.kind === 'artifact' && e.artifactId === d.artifactId,
    )?.artifactTitle;
  });
  const title = tabTitle(tab, row?.name, jobs, pad?.name, artifactTitle);
  const dirty = isTabDirty(tab);
  return (
    <div
      role="tab"
      tabIndex={0}
      aria-selected={active}
      className={`pane-tab${active ? ' active' : ''}${dragOver ? ' drag-over' : ''}`}
      data-testid={`tab-${tab.id}`}
      title={title}
      draggable
      onClick={on.onActivate}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          on.onActivate();
        }
      }}
      onAuxClick={(e) => {
        // Middle-click closes a tab (spec/14 § Panes and tabs).
        if (e.button === 1) {
          e.preventDefault();
          on.onClose();
        }
      }}
      onContextMenu={on.onContextMenu}
      onDragStart={on.onDragStart}
      onDragOver={on.onDragOver}
      onDragLeave={on.onDragLeave}
      onDrop={on.onDrop}
      onDragEnd={on.onDragEnd}
    >
      {badge ? (
        <StatusBadge
          badge={badge}
          pendingWake={row?.pendingWake ?? null}
          failureReason={row?.chatStatus?.message ?? null}
        />
      ) : (
        tabIcon(tab.descriptor)
      )}
      <span className="pane-tab-title">{title}</span>
      {dirty ? (
        <span
          className="pane-tab-dirty-dot"
          data-testid={`tab-dirty-${tab.id}`}
          aria-label="unsaved changes"
        />
      ) : null}
      <button
        type="button"
        tabIndex={-1}
        className="pane-tab-close"
        data-testid={`tab-close-${tab.id}`}
        aria-label="Close tab"
        title={shortcutTitle('Close tab', closeTabGlyphs)}
        onClick={(e) => {
          e.stopPropagation();
          on.onClose();
        }}
      >
        <CloseIcon size={12} />
      </button>
    </div>
  );
}

/** The + menu (spec/14 § Panes and tabs): this chat's things — its tools, its
 *  artifacts and Pads — then the other chats (choosing one switches this group
 *  to it), then the app's pages. Every item but a chat opens an ordinary tab;
 *  the menu's search box filters across all three. */
export function useNewTabItems(
  group: Group | null,
  open: boolean,
  /** The pane the new tab opens in; the group's active pane when the menu is not a pane's own. */
  inPane?: string,
): ContextMenuItem[] {
  const chatId = group?.chatId ?? null;
  const paneId = inPane ?? group?.activePaneId ?? '';
  const chats = useChatStore((s) => s.chats);
  const timeline = useChatStore((s) => (chatId ? s.timelines[chatId] : undefined));
  const pads = usePadsStore((s) => s.pads);
  const terminalOn = useExperimental('experimentalTerminal');
  const filesOn = useExperimental('experimentalFiles');
  const inboxOn = useExperimentalInbox();
  const triageOn = useExperimentalTriage();
  return useMemo(() => {
    if (!open || !group) return [];
    const openTab = (d: TabDescriptor) => (): void => {
      useLayoutStore.getState().setActivePane(paneId);
      useLayoutStore.getState().openTab(d, { placement: 'tab', paneId });
    };
    const tab = (
      id: string,
      label: string,
      d: TabDescriptor,
      section: string,
    ): ContextMenuItem => ({
      id,
      label,
      icon: tabIcon(d),
      run: openTab(d),
      section,
    });
    const out: ContextMenuItem[] = [];
    if (chatId !== null) {
      const here = chatTitle(chatId, chats[chatId]?.name);
      out.push(
        tab('new-chat', 'Chat', { kind: 'chat', chatId }, here),
        ...(terminalOn
          ? [tab('new-terminal', 'Terminal', { kind: 'terminal', chatId }, here)]
          : []),
        ...(filesOn
          ? [tab('new-files', 'Files', { kind: 'page', page: 'files', chatId }, here)]
          : []),
        tab('new-browser', 'Browser', { kind: 'browser', chatId }, here),
      );
      const seen = new Set<string>();
      for (const e of timeline ?? []) {
        if (e.kind !== 'artifact' || !e.artifactId || !e.artifactUrl || seen.has(e.artifactId))
          continue;
        seen.add(e.artifactId);
        // A Pad card is an artifact whose url is the Pad's own route; the Pads
        // list below covers it.
        if (/^\/pads\//.test(e.artifactUrl)) continue;
        out.push(
          tab(
            `new-artifact-${e.artifactId}`,
            e.artifactTitle ?? 'Artifact',
            {
              kind: 'page',
              page: 'artifact',
              chatId,
              artifactId: e.artifactId,
              url: new URL(e.artifactUrl, window.location.origin).toString(),
            },
            here,
          ),
        );
      }
      for (const pad of pads ?? []) {
        if (pad.chatId !== chatId) continue;
        out.push(
          tab(`new-pad-${pad.id}`, pad.name, { kind: 'page', page: 'pad', padId: pad.id }, here),
        );
      }
    }
    const others = Object.values(chats)
      .filter((r) => r.chatId !== chatId && r.status === 'active' && r.hidden !== true)
      .sort((a, b) => b.lastUpdated - a.lastUpdated);
    for (const r of others) {
      out.push({
        id: `chat-${r.chatId}`,
        label: chatTitle(r.chatId, r.name),
        icon: <StatusBadgeFor row={r} />,
        run: () => useLayoutStore.getState().showChat(r.chatId, { groupId: group.id }),
        section: 'Chats',
      });
    }
    out.push(
      ...(triageOn ? [tab('new-triage', 'Triage', { kind: 'page', page: 'triage' }, 'Pages')] : []),
      ...(inboxOn ? [tab('new-inbox', 'Inbox', { kind: 'page', page: 'inbox' }, 'Pages')] : []),
      tab('new-pads', 'Pads', { kind: 'page', page: 'pads' }, 'Pages'),
      tab('new-jobs', 'Jobs', { kind: 'page', page: 'jobs' }, 'Pages'),
      tab('new-settings', 'Settings', { kind: 'page', page: 'settings' }, 'Pages'),
    );
    return out;
  }, [open, chatId, chats, timeline, pads, group, paneId, terminalOn, filesOn, triageOn, inboxOn]);
}

/** A chat's status badge for a menu row. */
function StatusBadgeFor({ row }: { row: ChatRow }): JSX.Element {
  const badge = useChatBadge(row);
  if (!badge) return <></>;
  return (
    <StatusBadge
      badge={badge}
      pendingWake={row.pendingWake ?? null}
      failureReason={row.chatStatus?.message ?? null}
    />
  );
}

/** A tab's right-click menu (spec/14 § Opening things): the same three ways of
 *  opening as a chat row's — here, in a new group, in a new window — plus, for
 *  a page, to the side; and Close. */
function tabContextItems(tab: Tab, pane: LeafPane, group: Group): ContextMenuItem[] {
  const layout = useLayoutStore.getState();
  const isChat = tab.descriptor.kind === 'chat';
  return [
    {
      id: 'open-here',
      label: 'Open here',
      icon: <Layers size={14} aria-hidden />,
      run: () => {
        layout.setActivePane(pane.id);
        layout.setActiveTab(pane.id, tab.id);
      },
    },
    {
      id: 'open-new-group',
      label: 'Open in new group',
      icon: <PanelRightOpen size={14} aria-hidden />,
      run: () => {
        const at = layout.groups.findIndex((g) => g.id === group.id) + 1;
        layout.moveTabToNewGroup(pane.id, tab.id, at);
      },
    },
    ...(isChat
      ? []
      : [
          {
            id: 'split-right',
            label: 'Open to the side',
            icon: <PanelRightOpen size={14} aria-hidden />,
            run: () => layout.splitActivePane(pane.id, 'right', tab.id),
          },
        ]),
    {
      id: 'new-window',
      label: 'Open in new window',
      icon: <ExternalLink size={14} aria-hidden />,
      run: () => openTabInNewWindow(tab.descriptor),
    },
    ...(tab.descriptor.kind === 'chat'
      ? [
          {
            id: 'duplicate',
            label: 'Duplicate chat',
            icon: <Copy size={14} aria-hidden />,
            run: () => {
              const row =
                useChatStore.getState().chats[(tab.descriptor as { chatId: string }).chatId];
              if (row) void duplicateChat(row);
            },
          },
        ]
      : []),
    {
      id: 'close',
      label: 'Close tab',
      icon: <CloseIcon size={14} />,
      run: () => layout.closeTab(pane.id, tab.id),
    },
  ];
}
