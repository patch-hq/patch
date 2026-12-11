// Sidebar — three-column shell's left rail.
//
// Sections (top → bottom) per spec/14 ## Sidebar:
//   1. Brand row (`patch` Fraunces italic) + its superscript connection dot.
//   2. Manager (always pinned top).
//   3. Pinned chats (drag order; newly pinned on top).
//   4. Folders (collapsible, ordered by recent activity).
//   6. Lifecycle icons (Hidden, Archived, Snoozed, Deleted, Automations).
//   7. Bottom nav: Jobs + Settings.
// The + New chat button leads the fixed top band, directly under the brand row
// (spec/14 § Sidebar §8) — starting a chat is the most-reached-for action.

import type { DragEvent, JSX } from 'react';
import { useFocusedChatId } from '../stores/layoutStore.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  Archive,
  Boxes,
  ChevronLeft,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  MessageSquare,
} from 'lucide-react';
import { GettingStartedCard } from './GettingStarted.js';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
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
import type { ChatRow } from '../stores/types.js';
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
import { SidebarLifecycleIcons } from './SidebarLifecycleIcons.js';
import { ManagerRow, SidebarSkeleton } from './SidebarSkeleton.js';
import { SidebarNav } from './SidebarNav.js';
import { RecentFolders } from './SidebarRecentFolders.js';
import { SelectionBar, archiveAllInProject, archiveProject } from './SidebarSelection.js';
import { searchableQuery, searchHitSeq } from '../lib/chatSearch.js';
import { ChatSearchField, ChatSearchResults, SearchMatchLine } from './ChatSearch.js';
import { newChatPath } from '../lib/newChat.js';
import { openNewChatInNewWindow, openSidebarInNewWindow } from '../lib/newWindow.js';
import { DevSourceBadge } from './DevSourceBadge.js';
import { NotificationBell } from './NotificationBell.js';
import { shortcutTitle, useActionGlyphs } from '../lib/shortcuts.js';
import { NewChatSplit } from './NewChatSplit.js';
import { isRunning } from '../stores/types.js';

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
          forgottenFolders={forgottenFolders}
          forgetFolder={forgetFolder}
          collapsedFolders={effectiveCollapsed}
          toggleFolderCollapsed={toggleFolderCollapsed}
          searchQuery={searchQuery}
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
  forgottenFolders,
  forgetFolder,
  collapsedFolders,
  toggleFolderCollapsed,
  searchQuery,
}: {
  showSidebarSkeleton: boolean;
  onListEnter: () => void;
  onListLeave: () => void;
  view: Grouped;
  grouped: Grouped;
  grouping: SidebarGrouping;
  attentionOnly: boolean;
  attentionEmpty: boolean;
  forgottenFolders: string[];
  forgetFolder: (key: string) => void;
  collapsedFolders: string[];
  toggleFolderCollapsed: (folder: string) => void;
  searchQuery: string;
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
  const chatSort = useUiStore((s) => s.chatSort);
  const groupSort = useUiStore((s) => s.groupSort);
  const projectsManual = (groupSort === 'same-as-chats' ? chatSort : groupSort) === 'manual';
  const [folderDropOver, setFolderDropOver] = useState<string | null>(null);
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
      {/* Manager — always-visible top slot. */}
      {managerOn ? <ManagerRow row={grouped.manager} /> : null}

      {/* The chat search field (spec/14 § Chat search). Filtering to only
          chats needing attention is the sidebar view dropdown's Unread option
          now (spec/14 § Sidebar §1b) — the `attentionOnly` prop threaded
          through below still drives the filtering, set from there. */}
      <div className="sb-header" data-testid="sb-header">
        <div className="sb-top-row" data-testid="sb-top-row">
          <ChatSearchField />
        </div>
        {/* Getting started: under search, until every step is done or dropped. */}
        <GettingStartedCard />
        {/* Nothing to filter or sort until there is a chat. */}
        {hasChats ? (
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
      >
        {activeSearch !== null ? (
          <ChatSearchResults
            query={activeSearch}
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

      {attentionOnly ? null : <SidebarLifecycleIcons />}

      {/* Bottom nav. */}
      <SidebarNav />
    </>
  );
}
