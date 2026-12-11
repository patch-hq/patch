// Sidebar — three-column shell's left rail.
//
// Sections (top → bottom) per spec/14 ## Sidebar:
//   1. Brand row (`patch` Fraunces italic) + its superscript connection dot.
//   2. Manager (always pinned top).
//   3. Pinned chats (drag order; newly pinned on top).
//   4. Folders (collapsible, ordered by recent activity).
//   6. Archived row (collapsed default).
//   7. Bottom nav: Jobs + Settings.
// The + New chat button leads the fixed top band, directly under the brand row
// (spec/14 § Sidebar §8) — starting a chat is the most-reached-for action.

import type { DragEvent, JSX } from 'react';
import { useFocusedChatId } from '../stores/layoutStore.js';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  Archive,
  Boxes,
  Compass,
  Clock,
  EyeOff,
  Zap,
  ChevronLeft,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  MessageSquare,
} from 'lucide-react';
import { CloseIcon, DeleteIcon } from './icons.js';
import { GettingStartedCard } from './GettingStarted.js';
import { type PermissionMode, SPECIAL_THREAD_IDS } from '@patch/wire';
import { StatusBadge } from './StatusBadge.js';
import { ProjectSnoozeMenu } from './ProjectSnoozeMenu.js';
import { ProjectSnoozedRow } from './ProjectSnoozedRow.js';
import { SidebarViewMenu } from './SidebarViewMenu.js';
import { SidebarSortMenu } from './SidebarSortMenu.js';
import { BatchPanel } from './BatchPanel.js';
import { useChatStore } from '../stores/chatStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useBatchView } from '../stores/batchStore.js';
import { useExperimental, useExperimentalTasks } from '../stores/preferencesStore.js';
import { useSelectionStore } from '../stores/selectionStore.js';
import { getDesktopBridge } from '../lib/desktopBridge.js';
import { connectionSummary, hostsDown } from '../lib/connectionSummary.js';
import { api } from '../api/rest.js';
import type { ChatRow, SectionCounts } from '../stores/types.js';
import { snoozedRowsForStore } from '../lib/snoozedRows.js';
import {
  groupByStatus,
  groupChats,
  needsAttention,
  matchesStateFilter,
  sortAttentionQueue,
  captureOrder,
  applyFrozenOrder,
  type FrozenOrder,
  type Grouped,
  type SidebarGrouping,
  effectiveGrouping,
  groupByTasks,
} from '../lib/chatGroups.js';
import { TasksList, areaKey, UNSORTED_KEY } from './TasksList.js';
import { useTasksStore } from '../stores/tasksStore.js';
import { openPath, openRef } from '../lib/open.js';
import { folderBasename, projectLabel } from '../lib/projectLabel.js';
import { ChatRowView } from './SidebarChatRow.js';
import { DraftsSection } from './SidebarDrafts.js';
import { SidebarNav } from './SidebarNav.js';
import { RecentFolders } from './SidebarRecentFolders.js';
import { SelectionBar, archiveAllInProject, archiveProject } from './SidebarSelection.js';
import { isNearScrollBottom } from '../lib/scrollPaging.js';
import { searchableQuery, searchHitSeq } from '../lib/chatSearch.js';
import { ChatSearchField, ChatSearchResults, SearchMatchLine } from './ChatSearch.js';
import { WindowedRows } from './WindowedRows.js';
import { newChatPath } from '../lib/newChat.js';
import { openNewChatInNewWindow, openSidebarInNewWindow } from '../lib/newWindow.js';
import { DevSourceBadge } from './DevSourceBadge.js';
import { NotificationBell } from './NotificationBell.js';
import { shortcutTitle, useActionGlyphs } from '../lib/shortcuts.js';
import { NewChatSplit } from './NewChatSplit.js';
import { isRunning } from '../stores/types.js';

// The cold-storage icon row's tooltip (spec/14 § Sidebar §6): an icon-only
// button carries its label and count as its one hover/focus tooltip, same
// rule as any other icon-only control (spec/14 § Copy). `null` is "not known
// yet" and draws no count segment at all — the boot fetch hasn't landed, or
// it failed — never a `0`, which would misreport an empty section as unknown
// or vice versa.
function lifecycleTitle(label: string, count: number | null, chord?: string): string {
  const withCount = count === null ? label : `${label} · ${count}`;
  return chord ? shortcutTitle(withCount, chord) : withCount;
}
export function Sidebar({ standalone = false }: { standalone?: boolean } = {}): JSX.Element {
  const collapseGlyphs = useActionGlyphs('toggleSidebar');
  const chats = useChatStore((s) => s.chats);
  const hydrated = useChatStore((s) => s.hydrated);
  // Before the cold-start `GET /api/chats` lands (or a live reload — every
  // deploy reloads the SPA, see liveUpdate.ts), `chats` is genuinely empty —
  // not because there are no chats, but because none have arrived yet. A
  // `chat.state`/`mergeChats` row can land over the WS before that fetch
  // resolves though (a real chat, just not from `hydrate`), so the gate is on
  // having nothing to show, not merely on the flag: showing the skeleton over
  // actual rows would be its own glitch. Gates the pinned/folder rows below
  // from flashing their RESOLVED-EMPTY shape (spec/14 § "loading is drawn, not
  // implied").
  const showSidebarSkeleton = !hydrated && Object.keys(chats).length === 0;
  const activeChatId = useFocusedChatId();
  const connection = usePresenceStore((s) => s.connection);
  const hostOnline = usePresenceStore((s) => s.hostOnline);
  const hostStates = usePresenceStore((s) => s.hosts);
  const connectedAndOnline = connection === 'connected' && hostOnline;
  // Yellow when the server link is up but a host that has connected before is
  // offline — even if another host is still online (`hostOnline` is "any").
  const anyHostDown = connection === 'connected' && hostsDown(hostStates).length > 0;
  const setSidebarCollapsed = useUiStore((s) => s.setSidebarCollapsed);
  const hiddenOpen = useUiStore((s) => s.hiddenOpen);
  const setHiddenOpen = useUiStore((s) => s.setHiddenOpen);
  const archivedOpen = useUiStore((s) => s.archivedOpen);
  const setArchivedOpen = useUiStore((s) => s.setArchivedOpen);
  const deletedOpen = useUiStore((s) => s.deletedOpen);
  const setDeletedOpen = useUiStore((s) => s.setDeletedOpen);
  const snoozedOpen = useUiStore((s) => s.snoozedOpen);
  const setSnoozedOpen = useUiStore((s) => s.setSnoozedOpen);
  const automationsOpen = useUiStore((s) => s.automationsOpen);
  const setAutomationsOpen = useUiStore((s) => s.setAutomationsOpen);
  const attentionOnly = useUiStore((s) => s.attentionOnly);
  const forgottenFolders = useUiStore((s) => s.forgottenFolders);
  const forgetFolder = useUiStore((s) => s.forgetFolder);
  const collapsedFolders = useUiStore((s) => s.collapsedFolders);
  const toggleFolderCollapsed = useUiStore((s) => s.toggleFolderCollapsed);
  const searchQuery = useUiStore((s) => s.searchQuery);
  const stateFilter = useUiStore((s) => s.stateFilter);
  const sidebarWidth = useUiStore((s) => s.sidebarWidth);
  // Batch mode (patch/todo.md § Features to add). The tab at the top switches
  // between the normal chat list and the batch review view. The Manager is not
  // a sidebar view — it is a chat, with everything it watches beneath it
  // (spec/14 § Manager view).
  // Manager and Batch are experimental: absent unless Settings → Experimental
  // features is on, whatever mode the batch store last persisted.
  const managerOn = useExperimental('experimentalManager');
  const { running: batchRunning, shown: batchMode } = useBatchView();
  // The folder roster seeds Recent projects with folders whose chats are all
  // archived — after a reload those chats are absent from `chats` entirely
  // (spec/04 § Folders → Folder roster).
  const folderRoster = useChatStore((s) => s.folderRoster);
  // Section counts (spec/04 § Section counts) — what the collapsed lifecycle
  // rows show. `null` until the boot fetch lands (or if it failed), which draws
  // no badge; see the group's own comment below.
  const sectionCounts = useChatStore((s) => s.sectionCounts);
  const chatSort = useUiStore((s) => s.chatSort);
  const manualOrder = useUiStore((s) => s.manualOrder);
  const folderOrder = useUiStore((s) => s.folderOrder);
  const storedGrouping = useUiStore((s) => s.grouping);
  const grouping = effectiveGrouping(storedGrouping, useExperimentalTasks());
  const groupSort = useUiStore((s) => s.groupSort);
  const fresh = useMemo(
    () =>
      groupChats(Object.values(chats), folderRoster, {
        chatSort,
        groupSort,
        manualOrder,
        folderOrder,
      }),
    [chats, folderRoster, chatSort, groupSort, manualOrder, folderOrder],
  );
  // Nothing reorders while the pointer is over the list: the order is captured
  // as the pointer enters and held until it leaves, whatever the sort. Row data
  // (badges, names) keeps updating; only positions wait.
  const [frozenOrder, setFrozenOrder] = useState<FrozenOrder | null>(null);
  const freshRef = useRef(fresh);
  freshRef.current = fresh;
  const grouped = useMemo(
    () => (frozenOrder ? applyFrozenOrder(fresh, frozenOrder) : fresh),
    [fresh, frozenOrder],
  );
  // A manual drag-reorder is the one change the user asks for while the pointer
  // is over the list, so it must not be held back: re-capture the held order from
  // the new one. Without this the drop persisted but the rows stayed put until the
  // pointer left the list, which read as "manual sort does nothing".
  const manualOrderSeen = useRef(manualOrder);
  const folderOrderSeen = useRef(folderOrder);
  useEffect(() => {
    if (manualOrderSeen.current === manualOrder && folderOrderSeen.current === folderOrder) return;
    manualOrderSeen.current = manualOrder;
    folderOrderSeen.current = folderOrder;
    setFrozenOrder((held) => (held === null ? null : captureOrder(freshRef.current)));
  }, [manualOrder, folderOrder]);

  // Opening a row in needs-attention mode marks it read, which would
  // otherwise drop it out of the filter the instant you click it — the row
  // you're looking at vanishes under the pointer. Instead it's HELD: kept in
  // the filtered list (greyed like any other read row) for as long as it's
  // the chat you're actually looking at (Todoist: "a chat you are looking at
  // should show in the needs attention view, even if you clicked a
  // notification etc").
  //
  // This used to be detected by diffing needs-attention membership across
  // renders — hold it only if THIS chat was seen falling out of the filter
  // this session. That missed every path that lands on the chat already
  // read: a notification click, a deep link, a fresh page load straight into
  // `/chats/:id`. Those all route through the same `setActiveChat`
  // (ChatRoute.tsx) which marks the row read as part of activating it, so by
  // the time this component ever renders, the row was already gone from the
  // filter — there was no earlier render with it still "needing attention"
  // to diff against. Keying directly off `activeChatId` instead needs no
  // history: whatever chat is open right now is held, full stop, regardless
  // of how you got there.
  //
  // The hold still ends when you REPLY, not only when you navigate away.
  // Waiting for `activeChatId` to change meant the last chat in the queue
  // could never leave it: you answered it, it went back to `working`, and it
  // sat there as the only row with nothing to replace it (the user, Patch
  // Updates — "it should auto hide the current chat if you send a message
  // and it no longer passes filter. otherwise its stuck there as last
  // chat"). A send puts the chat into `running` (badge `working`), which is
  // the one state that is unambiguously "handed back to the agent" — the row
  // has stopped waiting on you, so the reason for holding it under the
  // pointer is gone.
  const activeIsWorking = activeChatId !== null && isRunning(chats[activeChatId]);
  const heldChatId = activeIsWorking ? null : activeChatId;

  // "Needs attention" mode: filter the active chat list to only chats that
  // need you — `done` (finished, unread) or `permission` (paused) — dropping
  // `working` + `read`. Empty folders fall away. The other-chats sections
  // (Drafts, Recent folders, Channels, Archived, Deleted) are hidden entirely
  // in this mode so the list is JUST what needs attention. The Manager control
  // row is unaffected.
  //
  // Rows keep the list's own order (sortAttentionQueue is the same stable
  // user-activity order), so a row never moves because an agent updated it.
  const view = useMemo(() => {
    // The state filter is applied FIRST and independently of attention mode:
    // "show me what failed" has to work whether or not the queue is on, and a
    // failed chat is in the attention queue anyway.
    const stateFiltered =
      stateFilter === 'all'
        ? grouped
        : {
            ...grouped,
            pinned: grouped.pinned.filter((c) => matchesStateFilter(c, stateFilter)),
            folders: grouped.folders
              .map((g) => ({
                ...g,
                rows: g.rows.filter((c) => matchesStateFilter(c, stateFilter)),
              }))
              .filter((f) => f.rows.length > 0),
          };
    if (!attentionOnly) return stateFiltered;
    const matches = (c: ChatRow): boolean => needsAttention(c) || c.chatId === heldChatId;
    const pinned = sortAttentionQueue(stateFiltered.pinned.filter(matches));
    const folders = stateFiltered.folders
      .map((g) => ({
        ...g,
        rows: sortAttentionQueue(g.rows.filter(matches)),
      }))
      .filter((f) => f.rows.length > 0);
    return { ...stateFiltered, pinned, folders };
  }, [grouped, attentionOnly, heldChatId, stateFilter]);
  const attentionEmpty = attentionOnly && view.pinned.length === 0 && view.folders.length === 0;

  // Collapsed projects (spec/14 § Sidebar §4). Needs-attention mode and the
  // state filter both narrow the list to a set the user has just asked for, so
  // a collapsed project that folded one of those matches away would read as the
  // filter having missed it. Collapse is SUSPENDED while either is on rather
  // than cleared, so the folds come back when the filter comes off. Memoised
  // for a stable identity — the drawn order below is published to the selection
  // store from an effect keyed on it.
  // A lone project is never folded: with one project, folding it empties the
  // list, and the first chat reads as having vanished.
  const soleProject = view.folders.length <= 1;
  const effectiveCollapsed = useMemo(
    () => (attentionOnly || stateFilter !== 'all' || soleProject ? [] : collapsedFolders),
    [attentionOnly, stateFilter, collapsedFolders, soleProject],
  );

  // Reserve the scrollbar's gutter only while a scrolling band actually shows
  // one (see `.sb-scrolling` in index.css).
  const asideRef = useRef<HTMLElement>(null);
  const scrolling = useBandsScrolling(asideRef);

  return (
    <aside
      ref={asideRef}
      className={`sb${scrolling ? ' sb-scrolling' : ''}`}
      data-testid="sidebar"
      style={{ width: standalone ? '100%' : sidebarWidth }}
    >
      <header className="sb-brand">
        <span className="brand-row">
          {/* Wordmark + its status light as one lockup (spec/14 § Sidebar §1):
              the dot rides the wordmark's ascender as a superscript, so the row
              reads as one mark with a state rather than two separate objects.
              Single status light: green = connected AND the daemon reachable,
              amber/grey otherwise. A connected WS with every daemon offline is
              not "connected" here — spec/12 § Surface connection state model:
              "There is no window where the UI says connected while the agent
              is actually unreachable." */}
          <span className="brand-lockup">
            <span className="brand-mark">patch</span>
            <span
              className={`conn-dot ${connectedAndOnline ? '' : 'offline'}${anyHostDown ? ' host-down' : ''}`}
              role="button"
              tabIndex={0}
              onClick={() => openRef({ kind: 'settings', page: 'hosts' })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ')
                  openRef({ kind: 'settings', page: 'hosts' });
              }}
              aria-label={`connection: ${connection === 'connected' ? (hostOnline ? 'connected' : 'host-offline') : connection}`}
              title={connectionSummary(
                connection,
                hostStates,
                getDesktopBridge() ? 'app' : 'browser',
              )}
              data-tooltip-full
              data-testid="conn-dot"
            />
          </span>
          <DevSourceBadge />
        </span>
        <span className="sb-brand-right">
          <NotificationBell />
          {/* Opens the sidebar in its own detached window (spec/14 § Sidebar
              §1, § New windows). Not shown in a window that IS that detached
              sidebar already — opening a sidebar-window from a sidebar-window
              would just chain them. */}
          {standalone ? null : (
            <button
              type="button"
              className="sidebar-collapse-btn"
              data-testid="sidebar-open-window"
              aria-label="Open sidebar in new window"
              title="Open sidebar in new window"
              onClick={() => openSidebarInNewWindow()}
            >
              <ExternalLink size={16} aria-hidden />
            </button>
          )}
          {/* Collapses the sidebar (spec/14 § Sidebar §1, ⌘/'s click equivalent).
              The whole `aside` unmounts once collapsed — SidebarExpandButton is
              the only way back. Not offered on a standalone sidebar window: it
              has nothing to collapse back into. */}
          {standalone ? null : (
            <button
              type="button"
              className="sidebar-collapse-btn"
              data-testid="sidebar-collapse"
              aria-label="Collapse sidebar"
              title={shortcutTitle('Collapse sidebar', collapseGlyphs)}
              onClick={() => setSidebarCollapsed(true)}
            >
              <ChevronLeft size={16} aria-hidden />
            </button>
          )}
        </span>
      </header>

      {/* + New chat — the first control under the brand row, in every view
          (spec/14 § Sidebar §8). Shared behaviour with the chat header's
          top-right New chat icon (lib/newChat: mint a fresh draft, purge blanks).
          A segmented split button (spec/14 § New windows): the wide segment
          starts the chat in this window, the caret opens a dropdown holding
          New chat in new window. */}
      <NewChatSplit
        onNewChat={() => {
          openPath(newChatPath());
        }}
        onNewWindow={() => openNewChatInNewWindow()}
      />

      {/* The sidebar's one view dropdown (spec/14 § Sidebar §1b). */}
      {batchMode ? (
        <>
          {batchRunning ? null : (
            <div className="sidebar-controls">
              <SidebarViewMenu />
            </div>
          )}
          {/* Manager stays reachable from its top slot even in batch view. */}
          {managerOn ? <ManagerRow row={grouped.manager} /> : null}
          <div className="sb-scroll" data-testid="sb-scroll">
            <BatchPanel />
          </div>
          <SidebarNav />
        </>
      ) : (
        <RegularSidebar
          showSidebarSkeleton={showSidebarSkeleton}
          view={view}
          grouped={grouped}
          onListEnter={() => setFrozenOrder(captureOrder(freshRef.current))}
          onListLeave={() => setFrozenOrder(null)}
          grouping={grouping}
          attentionOnly={attentionOnly}
          attentionEmpty={attentionEmpty}
          hiddenOpen={hiddenOpen}
          setHiddenOpen={setHiddenOpen}
          archivedOpen={archivedOpen}
          setArchivedOpen={setArchivedOpen}
          deletedOpen={deletedOpen}
          setDeletedOpen={setDeletedOpen}
          snoozedOpen={snoozedOpen}
          setSnoozedOpen={setSnoozedOpen}
          automationsOpen={automationsOpen}
          setAutomationsOpen={setAutomationsOpen}
          forgottenFolders={forgottenFolders}
          forgetFolder={forgetFolder}
          collapsedFolders={effectiveCollapsed}
          toggleFolderCollapsed={toggleFolderCollapsed}
          searchQuery={searchQuery}
          sectionCounts={sectionCounts}
        />
      )}
    </aside>
  );
}

/**
 * True while any of the sidebar's scrolling bands (`.sb-scroll`,
 * `.sb-lifecycle`) overflows, i.e. is drawing a scrollbar. Re-measured when a
 * band or its content changes size or children.
 */
function useBandsScrolling(asideRef: { current: HTMLElement | null }): boolean {
  const [scrolling, setScrolling] = useState(false);
  useLayoutEffect(() => {
    const aside = asideRef.current;
    if (!aside) return;
    const measure = (): void => {
      const bands = aside.querySelectorAll<HTMLElement>('.sb-scroll, .sb-lifecycle');
      setScrolling(Array.from(bands).some((b) => b.scrollHeight > b.clientHeight));
    };
    measure();
    const ro = new ResizeObserver(measure);
    const mo = new MutationObserver(() => {
      ro.disconnect();
      aside.querySelectorAll('.sb-scroll, .sb-lifecycle').forEach((b) => {
        ro.observe(b);
        Array.from(b.children).forEach((c) => ro.observe(c));
      });
      measure();
    });
    mo.observe(aside, { childList: true, subtree: true });
    mo.takeRecords();
    aside.querySelectorAll('.sb-scroll, .sb-lifecycle').forEach((b) => {
      ro.observe(b);
      Array.from(b.children).forEach((c) => ro.observe(c));
    });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [asideRef]);
  return scrolling;
}

/**
 * The regular (non-batch) sidebar body — Manager, pinned, drafts, folders,
 * recent folders, channels, the Archived/Deleted lifecycle group, and the
 * bottom nav. Extracted so the batch view can cleanly replace it.
 */
function RegularSidebar({
  showSidebarSkeleton,
  view,
  grouped,
  onListEnter,
  onListLeave,
  grouping,
  attentionOnly,
  attentionEmpty,
  hiddenOpen,
  setHiddenOpen,
  archivedOpen,
  setArchivedOpen,
  deletedOpen,
  setDeletedOpen,
  snoozedOpen,
  setSnoozedOpen,
  automationsOpen,
  setAutomationsOpen,
  forgottenFolders,
  forgetFolder,
  collapsedFolders,
  toggleFolderCollapsed,
  searchQuery,
  sectionCounts,
}: {
  showSidebarSkeleton: boolean;
  onListEnter: () => void;
  onListLeave: () => void;
  view: Grouped;
  grouped: Grouped;
  grouping: SidebarGrouping;
  attentionOnly: boolean;
  attentionEmpty: boolean;
  hiddenOpen: boolean;
  setHiddenOpen: (v: boolean) => void;
  archivedOpen: boolean;
  setArchivedOpen: (v: boolean) => void;
  deletedOpen: boolean;
  setDeletedOpen: (v: boolean) => void;
  snoozedOpen: boolean;
  setSnoozedOpen: (v: boolean) => void;
  automationsOpen: boolean;
  setAutomationsOpen: (v: boolean) => void;
  forgottenFolders: string[];
  forgetFolder: (key: string) => void;
  collapsedFolders: string[];
  toggleFolderCollapsed: (folder: string) => void;
  searchQuery: string;
  sectionCounts: SectionCounts | null;
}): JSX.Element {
  const managerOn = useExperimental('experimentalManager');
  const hydrated = useChatStore((s) => s.hydrated);
  // The Manager thread is always in the store; it has its own row, so it is
  // not a chat in the list. Counting it kept the empty state and the
  // group/sort controls wrong on every new install.
  const hasChats = useChatStore((s) =>
    Object.keys(s.chats).some((id) => id !== SPECIAL_THREAD_IDS.manager),
  );
  const noChats = !hasChats;
  const archivedGlyphs = useActionGlyphs('toggleArchived');
  const chatSort = useUiStore((s) => s.chatSort);
  const groupSort = useUiStore((s) => s.groupSort);
  const projectsManual = (groupSort === 'same-as-chats' ? chatSort : groupSort) === 'manual';
  const [folderDropOver, setFolderDropOver] = useState<string | null>(null);
  const bumpLifecycleScrollTick = useUiStore((s) => s.bumpLifecycleScrollTick);
  const presenceHosts = usePresenceStore((s) => s.hosts);
  const hostNames = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(presenceHosts).flatMap(([id, h]) =>
          h.host?.hostName ? [[id, h.host.hostName]] : [],
        ),
      ),
    [presenceHosts],
  );
  // Global chat search (spec/03 § Chat search): once the trimmed query is long
  // enough to send, the scrolling band shows results instead of the chat list.
  const activeSearch = searchableQuery(searchQuery);
  // A lifecycle view (Archived, Hidden, ...) replaces the chat list while open;
  // the toggles are exclusive, so at most one is.
  const openKind: LifecycleKind | null = attentionOnly
    ? null
    : hiddenOpen
      ? 'hidden'
      : archivedOpen
        ? 'archived'
        : snoozedOpen
          ? 'snoozed'
          : deletedOpen
            ? 'deleted'
            : automationsOpen
              ? 'automations'
              : null;
  const closeView = (): void => {
    setHiddenOpen(false);
    setArchivedOpen(false);
    setSnoozedOpen(false);
    setDeletedOpen(false);
    setAutomationsOpen(false);
  };
  // A cold-storage icon is drawn once its section has something in it (or is
  // open): five icons for five empty sections tell a newcomer nothing. A count
  // not loaded yet draws the icon, so a full section is never hidden.
  // Snoozed is the exception: it is always drawn, even at 0.
  const lifecycleShown = (kind: keyof SectionCounts, open: boolean): boolean =>
    kind === 'snoozed' || open || sectionCounts === null || sectionCounts[kind] > 0;
  const anyLifecycleShown =
    (['hidden', 'archived', 'snoozed', 'deleted', 'automations'] as const).some((k) =>
      lifecycleShown(k, false),
    ) || openKind !== null;
  // Multi-select (spec/14 § Sidebar → Selecting multiple rows): publish the
  // DRAWN order of the selectable rows — pinned first, then each folder group,
  // top to bottom — so a shift-click resolves a range the user can actually
  // see. Anything that leaves the list leaves the selection with it.
  // While search results replace the list there are no selectable rows drawn.
  const statusGroups = useMemo(
    () => (grouping === 'status' ? groupByStatus(view.folders) : []),
    [grouping, view.folders],
  );
  const taskAreas = useTasksStore((s) => s.areas);
  const taskList = useTasksStore((s) => s.tasks);
  const tasksView = useMemo(
    () =>
      grouping === 'tasks' ? groupByTasks(view.pinned, view.folders, taskAreas, taskList) : null,
    [grouping, view.pinned, view.folders, taskAreas, taskList],
  );
  // Pinned chats that sit in a task are drawn under it, not in Pinned.
  const pinnedShown = useMemo(
    () =>
      tasksView ? view.pinned.filter((c) => !tasksView.pinnedInTask.has(c.chatId)) : view.pinned,
    [view.pinned, tasksView],
  );
  const listedGroups = grouping === 'status' ? statusGroups : view.folders;
  const selectableOrder = useMemo(() => {
    if (activeSearch !== null) return [];
    if (tasksView !== null) {
      // Drawn order: Pinned, then each open area's tasks, then Unsorted.
      const tasksDrawn = tasksView.areas.flatMap((a) =>
        collapsedFolders.includes(areaKey(a.id)) ? [] : a.tasks.flatMap((t) => t.rows),
      );
      const unsorted = collapsedFolders.includes(UNSORTED_KEY) ? [] : tasksView.unsorted;
      return [...pinnedShown, ...tasksDrawn, ...unsorted].map((c) => c.chatId);
    }
    return [
      ...view.pinned,
      ...listedGroups.flatMap((f) => (collapsedFolders.includes(f.key) ? [] : f.rows)),
    ].map((c) => c.chatId);
  }, [view, listedGroups, collapsedFolders, activeSearch, tasksView, pinnedShown]);
  useEffect(() => {
    useSelectionStore.getState().setOrder(selectableOrder);
  }, [selectableOrder]);

  return (
    <>
      {/* Manager — always-visible top slot. Not in a lifecycle view, which is
          its own list. */}
      {openKind === null && managerOn ? <ManagerRow row={grouped.manager} /> : null}

      {/* The chat search field (spec/14 § Chat search). Filtering to only
          chats needing attention is the sidebar view dropdown's Unread option
          now (spec/14 § Sidebar §1b) — the `attentionOnly` prop threaded
          through below still drives the filtering, set from there. */}
      <div className="sb-header" data-testid="sb-header">
        <div className="sb-top-row" data-testid="sb-top-row">
          <ChatSearchField
            placeholder={
              openKind !== null && LIFECYCLE_SEARCH.includes(openKind)
                ? `Search ${LIFECYCLE_LABELS[openKind].toLowerCase()}`
                : undefined
            }
          />
        </div>
        {/* Getting started: under search, until every step is done or dropped. */}
        {openKind === null ? <GettingStartedCard /> : null}
        {/* A lifecycle view is its own list: the chat list's view and sort
            controls do not apply to it. */}
        {/* Nothing to filter or sort until there is a chat. */}
        {openKind === null && hasChats ? (
          <div className="sidebar-controls">
            <SidebarViewMenu />
            <SidebarSortMenu />
          </div>
        ) : null}
      </div>

      {/* Bulk actions for a shift-click selection (spec/14 § Sidebar →
          Selecting multiple rows). Absent while nothing is selected. Part of
          the FIXED band, not the list: a range routinely runs past the rows on
          screen, so a bar inside the scroll region would offer archive and
          delete for chats the user can't see and then scroll out of reach
          itself. */}
      <SelectionBar />

      {/* The scrolling middle band (spec/14 § Sidebar → Scroll regions). ONLY
          the chat list scrolls: everything above (brand, tabs, needs-attention,
          Manager, the selection bar) and below (Archived/Deleted, nav, + New
          chat) is fixed, so those controls never scroll out of reach however
          many chats there are. */}
      <div
        className="sb-scroll"
        data-testid="sb-scroll"
        onMouseEnter={onListEnter}
        onMouseLeave={onListLeave}
        data-scroll-host
        onScroll={
          openKind === null
            ? undefined
            : (e) => {
                if (isNearScrollBottom(e.currentTarget)) bumpLifecycleScrollTick();
              }
        }
      >
        {openKind !== null ? (
          <div className="lifecycle-view-head" data-testid="lifecycle-view-head">
            <span className="lifecycle-view-title">{LIFECYCLE_LABELS[openKind]}</span>
            {sectionCounts !== null ? (
              <span className="lifecycle-view-count" data-testid="lifecycle-view-count">
                {sectionCounts[openKind].toLocaleString('en-GB')}
              </span>
            ) : null}
            <button
              type="button"
              className="lifecycle-view-close"
              data-testid="lifecycle-view-close"
              aria-label={`Close ${LIFECYCLE_LABELS[openKind].toLowerCase()}`}
              onClick={closeView}
            >
              <CloseIcon size={16} />
            </button>
          </div>
        ) : null}
        {openKind !== null && activeSearch === null ? (
          <div className="lifecycle-view" data-testid={`${openKind}-panel`}>
            {openKind === 'hidden' ? (
              <HiddenSection hidden={grouped.hidden} />
            ) : openKind === 'archived' ? (
              <ArchivedSection archived={grouped.archived} />
            ) : openKind === 'snoozed' ? (
              <SnoozedSection snoozed={grouped.snoozed} />
            ) : openKind === 'deleted' ? (
              <DeletedSection deleted={grouped.deleted} />
            ) : (
              <AutomationsSection automations={grouped.automations} />
            )}
          </div>
        ) : activeSearch !== null ? (
          <ChatSearchResults
            query={activeSearch}
            section={
              openKind !== null && LIFECYCLE_SEARCH.includes(openKind)
                ? (openKind as 'hidden' | 'archived' | 'snoozed')
                : undefined
            }
            renderRow={(row, hit) => (
              <ChatRowView
                key={row.chatId}
                row={row}
                archived={row.status === 'archived'}
                seq={searchHitSeq(hit)}
                matchLine={<SearchMatchLine hit={hit} />}
              />
            )}
          />
        ) : (
          <>
            {/* Pinned chats — drag order, newly pinned on top. */}
            {!showSidebarSkeleton && pinnedShown.length > 0 ? (
              <section className="sb-pinned" data-testid="pinned-section">
                {pinnedShown.map((c) => (
                  <ChatRowView key={c.chatId} row={c} pinned />
                ))}
                <div className="pinned-div" />
              </section>
            ) : null}

            {/* Drafts — unsent new chats (spec/14 § New chat drafts). Switchable.
          Hidden in needs-attention mode (drafts aren't finished chats). */}
            {attentionOnly ? null : <DraftsSection />}

            {/* First-load skeleton (spec/14 § "loading is drawn, not implied") —
          the pinned/folder rows below would otherwise flash empty, then pop in
          once GET /api/chats resolves. Every deploy triggers this: the SPA
          reloads itself on the new bundle hash (liveUpdate.ts), which re-runs
          this fetch from cold on an otherwise-populated sidebar. */}
            {showSidebarSkeleton ? <SidebarSkeleton /> : null}

            {/* Nothing yet: a new install has no chats, and a blank list reads
                as broken. With no AI connected the next step is connecting one. */}
            {!showSidebarSkeleton && hydrated && noChats && !attentionOnly ? (
              <div className="sb-empty" data-testid="sidebar-empty">
                <MessageSquare size={36} strokeWidth={1.5} aria-hidden />
                <span>No chats yet</span>
              </div>
            ) : null}

            {/* Empty state for needs-attention mode when nothing matches. */}
            {!showSidebarSkeleton && attentionEmpty ? (
              <div className="empty-hint" data-testid="attention-empty">
                Nothing needs attention.
              </div>
            ) : null}

            {/* Folders. A group whose folder is EMPTY has no project name to head
          it with, and a folder header is only ever the name of a project: an
          empty one drew a nameless heading over the rows, with two archive
          buttons that would have archived "project ''". `chatStore`'s
          optimistic seed gives a row `folder: ''` until `chat.spawned` names
          one, so this is reachable in normal use, not only from a bad row —
          those rows are still listed (hiding a chat is worse), just unheaded
          until the folder is known. */}
            {!showSidebarSkeleton &&
              grouping === 'status' &&
              statusGroups.map((g) => {
                const collapsed = collapsedFolders.includes(g.key);
                return (
                  <section
                    key={g.key}
                    className="sb-folder"
                    data-testid={`status-section-${g.key}`}
                  >
                    <div className="folder-head">
                      <button
                        type="button"
                        className="folder-head-toggle"
                        data-testid={`status-collapse-${g.key}`}
                        aria-expanded={!collapsed}
                        aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${g.label}`}
                        onClick={() => toggleFolderCollapsed(g.key)}
                      >
                        {collapsed ? (
                          <ChevronRight size={13} aria-hidden className="folder-head-chev" />
                        ) : (
                          <ChevronDown size={13} aria-hidden className="folder-head-chev" />
                        )}
                        <span className="folder-head-label">{g.label}</span>
                      </button>
                      {collapsed ? (
                        <span className="folder-head-count" data-testid={`status-count-${g.key}`}>
                          {g.rows.length}
                        </span>
                      ) : null}
                      <span className="folder-head-badge" data-testid={`status-badge-${g.key}`}>
                        <StatusBadge badge={g.icon} pendingWake={null} failureReason={null} />
                      </span>
                    </div>
                    {collapsed
                      ? null
                      : g.rows.map((c) => (
                          <ChatRowView
                            key={c.chatId}
                            row={c}
                            project={projectLabel(c.folder, c.hostId, view.folders, hostNames)}
                          />
                        ))}
                  </section>
                );
              })}
            {!showSidebarSkeleton && tasksView !== null ? (
              <TasksList
                view={tasksView}
                collapsedFolders={collapsedFolders}
                toggleCollapsed={toggleFolderCollapsed}
                renderRow={(c) => <ChatRowView key={c.chatId} row={c} />}
                renderUnsortedRow={(c) => (
                  <ChatRowView
                    key={c.chatId}
                    row={c}
                    project={projectLabel(c.folder, c.hostId, view.folders, hostNames)}
                  />
                )}
              />
            ) : null}
            {!showSidebarSkeleton &&
              grouping === 'project' &&
              view.folders.map(({ key, hostId, folder, rows, snoozed }) => {
                const collapsed = collapsedFolders.includes(key);
                const projectName = projectLabel(folder, hostId, view.folders, hostNames);
                return folderBasename(folder) === '' ? (
                  <section key={key} className="sb-folder" data-testid="folder-section-unfiled">
                    {rows.map((c) => (
                      <ChatRowView key={c.chatId} row={c} />
                    ))}
                  </section>
                ) : (
                  <section key={key} className="sb-folder">
                    {/* Header shows the project NAME (basename); full path on hover.
              Two hover-revealed archive buttons: the first archives the project
              AS LISTED (these rows), the second archives ALL in the project —
              including the pinned and snoozed chats that are drawn in their own
              sections and so survive the first one. A third control, the snooze
              clock (ProjectSnoozeMenu), reaches that same "all in project" set —
              there's no "as listed" snooze, since "whole workspace" is the whole
              point (Todoist: "patch ability to snooze a whole workspace"). */}
                    <div
                      className={folderDropOver === key ? 'folder-head drop-target' : 'folder-head'}
                      title={folder}
                      data-folder-key={key}
                      data-testid={`folder-head-${key}`}
                      {...(projectsManual
                        ? {
                            draggable: true,
                            onDragStart: (e: DragEvent) => {
                              e.dataTransfer.setData('application/x-patch-folder', key);
                              e.dataTransfer.effectAllowed = 'move';
                            },
                            onDragOver: (e: DragEvent) => {
                              if (!e.dataTransfer.types.includes('application/x-patch-folder'))
                                return;
                              e.preventDefault();
                              setFolderDropOver(key);
                            },
                            onDragLeave: () => setFolderDropOver(null),
                            onDrop: (e: DragEvent) => {
                              e.preventDefault();
                              setFolderDropOver(null);
                              const dragKey = e.dataTransfer.getData('application/x-patch-folder');
                              if (dragKey === '' || dragKey === key) return;
                              const siblings = view.folders
                                .filter((f) => folderBasename(f.folder) !== '')
                                .map((f) => f.key);
                              if (!siblings.includes(dragKey)) return;
                              useUiStore.getState().moveFolderManual(siblings, dragKey, key);
                            },
                          }
                        : {})}
                    >
                      {/* The project name IS the disclosure control (spec/14 §4) —
                  a chevron plus the label, so the whole name is the hit area
                  rather than a 13px glyph beside it. A button, not the head
                  div, because the head already carries two buttons of its
                  own and a button cannot nest. */}
                      <button
                        type="button"
                        className="folder-head-toggle"
                        data-testid={`folder-collapse-${folder}`}
                        aria-expanded={!collapsed}
                        aria-label={`${collapsed ? 'Expand' : 'Collapse'} project ${projectName}`}
                        disabled={view.folders.length <= 1}
                        onClick={() => toggleFolderCollapsed(key)}
                      >
                        {collapsed ? (
                          <ChevronRight size={13} aria-hidden className="folder-head-chev" />
                        ) : (
                          <ChevronDown size={13} aria-hidden className="folder-head-chev" />
                        )}
                        <span className="folder-head-label">{projectName}</span>
                      </button>
                      {/* How many rows the fold is hiding — the header is otherwise
                  identical collapsed or open. */}
                      {collapsed ? (
                        <span className="folder-head-count" data-testid={`folder-count-${folder}`}>
                          {rows.length}
                        </span>
                      ) : null}
                      <span className="folder-head-actions">
                        <button
                          type="button"
                          className="folder-archive-btn"
                          data-testid={`folder-new-chat-${folder}`}
                          title={`New chat in ${folder}`}
                          aria-label={`New chat in project ${projectName}`}
                          onClick={() => openRef({ kind: 'newChat', folder, host: hostId })}
                        >
                          <Plus size={13} aria-hidden />
                        </button>
                        <button
                          type="button"
                          className="folder-archive-btn"
                          data-testid={`folder-archive-${folder}`}
                          title="Archive listed"
                          aria-label={`archive project ${projectName}`}
                          onClick={() => archiveProject(projectName, rows)}
                        >
                          <Archive size={13} aria-hidden />
                        </button>
                        <button
                          type="button"
                          className="folder-archive-btn"
                          data-testid={`folder-archive-all-${folder}`}
                          title="Archive all"
                          aria-label={`archive all in project ${projectName}`}
                          onClick={() => archiveAllInProject(projectName, folder, hostId)}
                        >
                          <Boxes size={13} aria-hidden />
                        </button>
                        <ProjectSnoozeMenu folder={folder} hostId={hostId} name={projectName} />
                      </span>
                    </div>
                    {collapsed ? null : rows.map((c) => <ChatRowView key={c.chatId} row={c} />)}
                    {collapsed ? null : <ProjectSnoozedRow folder={folder} rows={snoozed} />}
                  </section>
                );
              })}

            {/* The remaining collections (Recent folders, Archived,
          Deleted) are "other chats" — hidden entirely in needs-attention mode
          so the sidebar shows JUST what needs attention. */}
            {attentionOnly ? null : (
              <>
                {/* Recent folders (spec/14 § Sidebar → Recent folders, E6): every folder
          that has a chat — INCLUDING folders whose chats are all archived, so
          they stay reachable as an entry point to start a new chat. Special
          threads are excluded (Manager lives in its own top slot — E2). Each
          row starts a new chat in that folder; the × forgets it. */}
                <RecentFolders
                  folders={grouped.recentFolders.filter(
                    // A bare path is a forget saved before recents were per host:
                    // it forgot that path wherever it lived.
                    (f) =>
                      !forgottenFolders.includes(f.key) && !forgottenFolders.includes(f.folder),
                  )}
                  shownProjects={view.folders}
                  hostNames={hostNames}
                  onForget={forgetFolder}
                />
              </>
            )}
          </>
        )}
      </div>

      {/* Hidden, Archived, Snoozed, Deleted, Automations — the lifecycle "cold
          storage" controls, one icon-only row (spec/14 §6, "single icon
          buttons on a bottom row" — App Updates: "patch hidden archived etc").
          Sitting AFTER the scroll region — which grows to absorb the free
          vertical space — pins the group to the bottom, directly over the
          nav, rather than floating in the middle after the folders when the
          list is short. A hairline (`.sb-lifecycle`'s own border-top) is the
          divider that marks it off from the chat list above, on top of the
          space that already separated them — the group reads as its own
          bottom-of-window strip, not a continuation of the list. Hidden in
          needs-attention mode along with the other "other chats".

          Each icon carries its label and count as a tooltip (native `title`,
          same mechanism every other icon-only control in the sidebar uses —
          spec/14 § Copy), shown on hover/focus rather than drawn on the row:
          five always-on text rows cost more of the sidebar's fixed bottom
          band than a row of icons does, and the size of a section only
          matters at the moment you're deciding whether to open it. The count
          in the tooltip is the server's own total (spec/04 § Section counts),
          NOT `grouped.<section>.length`: these lists lazy-load on expand, so
          before a section has been opened the store holds none of its rows
          and a locally-derived count would confidently read `0`.

          A `null` count draws no count segment at all (lifecycleTitle) — the
          boot fetch has not landed, or it failed (which raises a toast). NOT
          a `0`: the count doubles as the entire empty state, since an empty
          section renders no body at all, so a placeholder zero would read as
          a definitive "nothing in there". */}
      {attentionOnly || !anyLifecycleShown ? null : (
        <div
          className="sb-lifecycle"
          data-testid="sb-lifecycle"
          onScroll={(e) => {
            // Every open section re-checks itself on a bump (§ useLifecyclePaging
            // above) — this band can hold more than one at once, and it's simpler
            // for each to no-op when it isn't the one near the bottom than for
            // this handler to work out which is.
            if (isNearScrollBottom(e.currentTarget)) bumpLifecycleScrollTick();
          }}
        >
          <div className="sb-lifecycle-icons" data-testid="sb-lifecycle-icons">
            {/* Hidden (spec/04 § Hidden). Chats running out of the way —
            usually a job's runs whose action sets `startHidden`. Collapsed by
            default; expanding lazily loads them, as they're absent from the
            active `GET /api/chats` snapshot. Each row can be shown. */}
            {lifecycleShown('hidden', hiddenOpen) ? (
              <button
                type="button"
                className={`arch-toggle${hiddenOpen ? ' active' : ''}`}
                data-testid="hidden-toggle"
                title={lifecycleTitle(
                  'Hidden',
                  sectionCounts === null ? null : sectionCounts.hidden,
                )}
                aria-pressed={hiddenOpen}
                onClick={() => setHiddenOpen(!hiddenOpen)}
              >
                <EyeOff size={18} aria-hidden className="arch-icon" />
              </button>
            ) : null}

            {/* Archived. */}
            {lifecycleShown('archived', archivedOpen) ? (
              <button
                type="button"
                className={`arch-toggle${archivedOpen ? ' active' : ''}`}
                data-testid="archived-toggle"
                title={lifecycleTitle(
                  'Archived',
                  sectionCounts === null ? null : sectionCounts.archived,
                  archivedGlyphs,
                )}
                aria-pressed={archivedOpen}
                onClick={() => setArchivedOpen(!archivedOpen)}
              >
                <Archive size={18} aria-hidden className="arch-icon" />
              </button>
            ) : null}

            {/* Snoozed (spec/04 § Snooze). Collapsed by default; expanding
            lazily loads chats that are snoozed into the future — they're
            absent from the active `GET /api/chats` snapshot. Each row shows
            its wake time and can be unsnoozed. */}
            {lifecycleShown('snoozed', snoozedOpen) ? (
              <button
                type="button"
                className={`arch-toggle${snoozedOpen ? ' active' : ''}`}
                data-testid="snoozed-toggle"
                title={lifecycleTitle(
                  'Snoozed',
                  sectionCounts === null ? null : sectionCounts.snoozed,
                )}
                aria-pressed={snoozedOpen}
                onClick={() => setSnoozedOpen(!snoozedOpen)}
              >
                <Clock size={18} aria-hidden className="arch-icon" />
              </button>
            ) : null}

            {/* Deleted (soft-delete, spec/04 § Lifecycle → E5). Collapsed by
            default; expanding lazily loads soft-deleted chats. Each row can be
            restored. */}
            {lifecycleShown('deleted', deletedOpen) ? (
              <button
                type="button"
                className={`arch-toggle${deletedOpen ? ' active' : ''}`}
                data-testid="deleted-toggle"
                title={lifecycleTitle(
                  'Deleted',
                  sectionCounts === null ? null : sectionCounts.deleted,
                )}
                aria-pressed={deletedOpen}
                onClick={() => setDeletedOpen(!deletedOpen)}
              >
                <DeleteIcon size={18} className="arch-icon" />
              </button>
            ) : null}

            {/* Automations (spec/08 § Action, spec/14 § Sidebar). Every chat a
            job's `spawn` action created, FIFO oldest-first (a run updating
            settles at the bottom instead of jumping the whole list down) — an
            ADDITIONAL always-current view, independent of the chat's own
            hidden/archived/snoozed state (a job's chat often starts hidden,
            so without this row its progress is invisible until you think to
            check Hidden). Collapsed by default; expanding lazily loads
            job-spawned chats the active snapshot excludes. */}
            {lifecycleShown('automations', automationsOpen) ? (
              <button
                type="button"
                className={`arch-toggle${automationsOpen ? ' active' : ''}`}
                data-testid="automations-toggle"
                title={lifecycleTitle(
                  'Automations',
                  sectionCounts === null ? null : sectionCounts.automations,
                )}
                aria-pressed={automationsOpen}
                onClick={() => setAutomationsOpen(!automationsOpen)}
              >
                <Zap size={18} aria-hidden className="arch-icon" />
              </button>
            ) : null}
          </div>
        </div>
      )}

      {/* Bottom nav. */}
      <SidebarNav />
    </>
  );
}

type LifecycleKind = 'hidden' | 'archived' | 'snoozed' | 'deleted' | 'automations';
const LIFECYCLE_LABELS: Record<LifecycleKind, string> = {
  hidden: 'Hidden',
  archived: 'Archived',
  snoozed: 'Snoozed',
  deleted: 'Deleted',
  automations: 'Automations',
};
// The kinds the server's chat search can place a hit in.
const LIFECYCLE_SEARCH: readonly LifecycleKind[] = ['hidden', 'archived', 'snoozed'];

/** One page's worth of rows at a time (spec/14 § Sidebar item 6: "load a
 *  limited number... then load more on scroll"). */
const LIFECYCLE_PAGE_SIZE = 30;

/**
 * Shared pagination scaffolding for the five lifecycle sections below. Loads
 * one page on mount — each of these components only mounts once its panel is
 * expanded, so "mount" already means "just opened" — then loads the next page
 * whenever the shared scroll region (the sidebar's `.sb-lifecycle` band, or
 * `/lifecycle/:kind`'s own `.lifecycle-route`) reports it neared its bottom
 * via `uiStore.lifecycleScrollTick`. That tick is a single shared counter
 * rather than a per-section flag: more than one panel can be open in the same
 * band at once, and it's cheaper for every mounted section to just re-check
 * itself on a bump than for the scroll host to work out which one the bump
 * was actually about — a section that has nothing left to fetch, or is mid-page
 * already, simply no-ops.
 *
 * `fetchPage` and `fold` are the only section-specific parts: which endpoint
 * to page through, and how to map its rows into the store.
 */
function useLifecyclePaging(
  fetchPage: (opts: {
    limit: number;
    cursor?: string;
  }) => Promise<{ chats: unknown[]; nextCursor: string | null }>,
  fold: (chats: unknown[]) => void,
  label: string,
): { error: string | null } {
  const [error, setError] = useState<string | null>(null);
  // `undefined` = first page not back yet; `null` = nothing further to fetch;
  // a string = the cursor the next page starts after.
  const nextCursorRef = useRef<string | null | undefined>(undefined);
  const loadingRef = useRef(false);
  const mountedRef = useRef(true);
  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;
  const foldRef = useRef(fold);
  foldRef.current = fold;
  const tick = useUiStore((s) => s.lifecycleScrollTick);
  // Baselined to whatever the tick already was, so a bump from a DIFFERENT
  // section that happened before this one ever mounted doesn't read as "the
  // scroll region just moved" on this section's very first render.
  const seenTickRef = useRef(tick);

  const load = useCallback(
    (cursor: string | undefined) => {
      if (loadingRef.current) return;
      loadingRef.current = true;
      fetchRef
        .current(
          cursor === undefined
            ? { limit: LIFECYCLE_PAGE_SIZE }
            : { limit: LIFECYCLE_PAGE_SIZE, cursor },
        )
        .then(
          (r) => {
            loadingRef.current = false;
            if (!mountedRef.current) return;
            foldRef.current(r.chats);
            nextCursorRef.current = r.nextCursor;
            setError(null);
          },
          (e: unknown) => {
            loadingRef.current = false;
            if (!mountedRef.current) return;
            setError(`Failed to load ${label}: ${(e as Error).message}`);
          },
        );
    },
    [label],
  );

  useEffect(() => {
    mountedRef.current = true;
    nextCursorRef.current = undefined;
    load(undefined);
    return () => {
      mountedRef.current = false;
    };
  }, [load]);

  useEffect(() => {
    if (tick === seenTickRef.current) return;
    seenTickRef.current = tick;
    const next = nextCursorRef.current;
    if (next === null || next === undefined) return;
    load(next);
  }, [tick, load]);

  return { error };
}

/**
 * The archived list. Searching archived chats is the sidebar's global chat
 * search (components/ChatSearch.tsx), which covers every section.
 */
export function ArchivedSection({ archived }: { archived: ChatRow[] }): JSX.Element {
  const mergeChats = useChatStore((s) => s.mergeChats);

  // Lazily fold the archived chats into the store a page at a time, starting
  // when the section is first expanded (this component only mounts when
  // open). The cold-start roster (GET /api/chats) excludes archived to keep
  // the active inbox snapshot small; these rows are what the archived list
  // reads. NO FALLBACK: a load failure surfaces as an error.
  const { error } = useLifecyclePaging(
    (opts) => api.listChatsArchived(opts),
    (chats) => {
      const rows = (
        chats as Array<{
          chatId: string;
          name: string | null;
          preview: string | null;
          folder: string;
          chatStatus?: import('@patch/wire').ChatStatusInfo;
          status: 'active' | 'archived' | 'errored';
          pinned: boolean;
          pinnedAt: number | null;
          lastUpdated: number;
          lastUserActivity?: number;
          hostId: string;
          permissionMode: PermissionMode;
          jobId: string | null;
          hidden?: boolean;
        }>
      ).map((c) => ({
        chatId: c.chatId,
        name: c.name,
        // G2-d4: carry the first-message preview so archived rows are labelled
        // distinctly even when several chats share a folder basename.
        preview: c.preview,
        hostId: c.hostId,
        permissionMode: c.permissionMode,
        folder: c.folder,
        ...(c.chatStatus ? { chatStatus: c.chatStatus } : {}),
        status: c.status,
        pinned: c.pinned,
        pinnedAt: c.pinnedAt,
        // Always false here: this endpoint lists ARCHIVED chats, and a
        // special thread (the only kind that can be `disabled`) can never
        // be archived (spec/06 § Disabled).
        disabled: false,
        lastUpdated: c.lastUpdated,
        lastUserActivity: c.lastUserActivity,
        jobId: c.jobId,
        // The server has always sent these; this mapper picked the response
        // apart field by field and left them behind, so every row in the one
        // section that holds job-spawned chats arrived with no status at all.
        // spec/04 § Hidden — an archived chat may keep the flag; it is where a
        // host message starting the chat again returns it to.
        hidden: c.hidden,
      }));
      mergeChats(rows);
    },
    'archived chats',
  );

  return (
    <section className="sb-archived" data-testid="archived-section">
      {error ? (
        <div className="empty-hint" data-testid="archived-load-error">
          {error}
        </div>
      ) : (
        <WindowedRows
          items={archived}
          itemKey={(c) => c.chatId}
          renderItem={(c) => <ChatRowView key={c.chatId} row={c} archived />}
        />
      )}
    </section>
  );
}

const SIDEBAR_SKELETON_WIDTHS = [62, 84, 48, 70, 56];

// The cold-start / post-deploy-reload placeholder for the pinned + folder
// rows below the fixed band — grey bars at row height, no copy, so the gap
// before `GET /api/chats` resolves reads as "arriving" rather than "you have
// no chats" (spec/14 § "loading is drawn, not implied").
function SidebarSkeleton(): JSX.Element {
  return (
    <div className="browse-skeleton" data-testid="sidebar-skeleton">
      {SIDEBAR_SKELETON_WIDTHS.map((w, i) => (
        <span key={i} className="browse-skeleton-line" style={{ width: `${w}%` }} />
      ))}
    </div>
  );
}

// The Manager row carries no explainer tooltip (spec/14 § Copy — no helper
// text): it has a visible label, and what Manager IS belongs in the thread, not
// in a two-sentence hover. Like every other row it falls back to its own full
// title as the tooltip, which is the one tooltip a clipped name must have.
function ManagerRow({ row }: { row: ChatRow | null }): JSX.Element {
  if (!row) {
    return (
      <div className="sb-row special" data-testid="manager-row-empty" title="Manager">
        <Compass className="manager-glyph" data-testid="manager-glyph" size={16} aria-hidden />
        <span className="name">Manager</span>
      </div>
    );
  }
  return <ChatRowView row={row} special />;
}

/**
 * Deleted (soft-delete) list (spec/04 § Lifecycle → E5). Lazily folds the
 * soft-deleted chats into the store the first time it opens (the cold-start
 * roster excludes them). Each row can be restored back to the active list.
 */
export function DeletedSection({ deleted }: { deleted: ChatRow[] }): JSX.Element {
  const mergeChats = useChatStore((s) => s.mergeChats);

  const { error } = useLifecyclePaging(
    (opts) => api.listChatsDeleted(opts),
    (chats) => {
      const rows = (
        chats as Array<{
          chatId: string;
          name: string | null;
          preview: string | null;
          folder: string;
          chatStatus?: import('@patch/wire').ChatStatusInfo;
          status: 'active' | 'archived' | 'errored' | 'deleted';
          pinned: boolean;
          pinnedAt: number | null;
          lastUpdated: number;
          lastUserActivity?: number;
          hostId: string;
          permissionMode: PermissionMode;
          jobId: string | null;
        }>
      ).map((c) => ({
        chatId: c.chatId,
        name: c.name,
        preview: c.preview,
        hostId: c.hostId,
        permissionMode: c.permissionMode,
        folder: c.folder,
        ...(c.chatStatus ? { chatStatus: c.chatStatus } : {}),
        status: c.status,
        pinned: c.pinned,
        pinnedAt: c.pinnedAt,
        disabled: false,
        lastUpdated: c.lastUpdated,
        lastUserActivity: c.lastUserActivity,
        jobId: c.jobId,
      }));
      mergeChats(rows);
    },
    'deleted chats',
  );

  return (
    <section className="sb-deleted" data-testid="deleted-section">
      {error ? (
        <div className="empty-hint" data-testid="deleted-load-error">
          {error}
        </div>
      ) : (
        // Nothing deleted renders nothing — the toggle's own `0` is the empty
        // state (spec/14 §6).
        <WindowedRows
          items={deleted}
          itemKey={(c) => c.chatId}
          renderItem={(c) => <ChatRowView key={c.chatId} row={c} deleted />}
        />
      )}
    </section>
  );
}

/**
 * Hidden section (spec/04 § Hidden, spec/14 § Sidebar item 6). The active-inbox
 * snapshot excludes hidden chats, so expanding the section folds them into the
 * store on demand — the same lazy-load shape as Snoozed. After that `chat.state`
 * keeps it live: a chat that is shown leaves, one that is hidden joins.
 */
export function HiddenSection({ hidden }: { hidden: ChatRow[] }): JSX.Element {
  const mergeChats = useChatStore((s) => s.mergeChats);

  const { error } = useLifecyclePaging(
    (opts) => api.listChatsHidden(opts),
    (chats) => {
      const rows = (
        chats as Array<{
          chatId: string;
          name: string | null;
          preview: string | null;
          folder: string;
          chatStatus?: import('@patch/wire').ChatStatusInfo;
          status: 'active' | 'archived' | 'errored' | 'deleted';
          pinned: boolean;
          pinnedAt: number | null;
          snoozedUntil: number | null;
          hidden: boolean;
          lastUpdated: number;
          lastUserActivity?: number;
          hostId: string;
          permissionMode: PermissionMode;
          jobId: string | null;
          backgroundTasks?: number | null;
          runningAgents?: number | null;
        }>
      ).map((c) => ({
        chatId: c.chatId,
        name: c.name,
        preview: c.preview,
        hostId: c.hostId,
        permissionMode: c.permissionMode,
        folder: c.folder,
        ...(c.chatStatus ? { chatStatus: c.chatStatus } : {}),
        status: c.status,
        pinned: c.pinned,
        pinnedAt: c.pinnedAt,
        disabled: false,
        snoozedUntil: c.snoozedUntil,
        hidden: c.hidden,
        lastUpdated: c.lastUpdated,
        lastUserActivity: c.lastUserActivity,
        jobId: c.jobId,
        // A hidden chat is expected to be doing something, so the row's badge
        // is the point of the section — carry what it is drawn from.
        backgroundTasks: c.backgroundTasks,
        runningAgents: c.runningAgents,
      }));
      mergeChats(rows);
    },
    'hidden chats',
  );

  return (
    <section className="sb-hidden" data-testid="hidden-section">
      {error ? (
        <div className="empty-hint" data-testid="hidden-load-error">
          {error}
        </div>
      ) : (
        // Nothing hidden renders nothing — the toggle's own `0` is the empty
        // state (spec/14 §6).
        <WindowedRows
          items={hidden}
          itemKey={(c) => c.chatId}
          renderItem={(c) => <ChatRowView key={c.chatId} row={c} hidden />}
        />
      )}
    </section>
  );
}

/**
 * Snoozed section (spec/04 § Snooze, spec/14 § Chat lifecycle → Snooze). The
 * active-inbox snapshot excludes snoozed chats, so expanding the section folds
 * them into the store on demand — the same lazy-load shape the Archived and
 * Deleted sections use.
 */
export function SnoozedSection({ snoozed }: { snoozed: ChatRow[] }): JSX.Element {
  const mergeChats = useChatStore((s) => s.mergeChats);

  const { error } = useLifecyclePaging(
    (opts) => api.listChatsSnoozed(opts),
    (chats) => mergeChats(snoozedRowsForStore(chats)),
    'snoozed chats',
  );

  return (
    <section className="sb-snoozed" data-testid="snoozed-section">
      {error ? (
        <div className="empty-hint" data-testid="snoozed-load-error">
          {error}
        </div>
      ) : (
        // Nothing snoozed renders nothing — the toggle's own `0` is the empty
        // state (spec/14 §6).
        <WindowedRows
          items={snoozed}
          itemKey={(c) => c.chatId}
          renderItem={(c) => <ChatRowView key={c.chatId} row={c} snoozed />}
        />
      )}
    </section>
  );
}

/**
 * Automations section (spec/08 § Action, spec/14 § Sidebar). Every chat a
 * job's `spawn` action created — most-recently-active first, independent of
 * the chat's own archived/active/snoozed state — lazily loaded the same way
 * Archived/Snoozed/Deleted are: `GET /api/chats?automations=only` returns the
 * full always-current set, merged into the store on expand. This is a
 * DUPLICATE view, not a distinct list — a row here also lives in whichever
 * other section it belongs to.
 */
export function AutomationsSection({ automations }: { automations: ChatRow[] }): JSX.Element {
  const mergeChats = useChatStore((s) => s.mergeChats);

  const { error } = useLifecyclePaging(
    (opts) => api.listChatsAutomations(opts),
    (chats) => {
      const rows = (
        chats as Array<{
          chatId: string;
          name: string | null;
          preview: string | null;
          folder: string;
          chatStatus?: import('@patch/wire').ChatStatusInfo;
          status: 'active' | 'archived' | 'errored' | 'deleted';
          pinned: boolean;
          pinnedAt: number | null;
          snoozedUntil: number | null;
          /**
           * spec/04 § Hidden. This list includes a job's hidden runs, so a row
           * that arrived without the flag would land in the active list.
           * Absent from an older server, which `mergeChats` reads as unknown.
           */
          hidden?: boolean;
          lastUpdated: number;
          lastUserActivity?: number;
          hostId: string;
          permissionMode: PermissionMode;
          jobId: string | null;
          /**
           * spec/02 § Background task completions. Absent from an older
           * server's response, which `mergeChats` reads as "unknown, keep
           * what you know" rather than as none running.
           */
          backgroundTasks?: number | null;
          runningAgents?: number | null;
        }>
      ).map((c) => ({
        chatId: c.chatId,
        name: c.name,
        preview: c.preview,
        hostId: c.hostId,
        permissionMode: c.permissionMode,
        folder: c.folder,
        ...(c.chatStatus ? { chatStatus: c.chatStatus } : {}),
        status: c.status,
        pinned: c.pinned,
        pinnedAt: c.pinnedAt,
        disabled: false,
        snoozedUntil: c.snoozedUntil,
        hidden: c.hidden,
        lastUpdated: c.lastUpdated,
        lastUserActivity: c.lastUserActivity,
        jobId: c.jobId,
        // This section exists to report whether a job-spawned chat is still
        // working, and a job whose whole payload is a backgrounded build is
        // exactly the case the badge was getting wrong.
        backgroundTasks: c.backgroundTasks,
        runningAgents: c.runningAgents,
      }));
      mergeChats(rows);
    },
    'automations',
  );

  return (
    <section className="sb-automations" data-testid="automations-section">
      {error ? (
        <div className="empty-hint" data-testid="automations-load-error">
          {error}
        </div>
      ) : (
        // No automations renders nothing — the toggle's own `0` is the empty
        // state (spec/14 §6).
        <WindowedRows
          items={automations}
          itemKey={(c) => c.chatId}
          renderItem={(c) => <ChatRowView key={c.chatId} row={c} automations />}
        />
      )}
    </section>
  );
}
