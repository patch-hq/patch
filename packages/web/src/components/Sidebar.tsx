// Sidebar — three-column shell's left rail.
//
// Sections (top → bottom) per spec/14 ## Sidebar:
//   1. Brand row (`patch` Fraunces italic) + its superscript connection dot.
//   2. Manager (always pinned top).
//   3. Pinned chats (drag order; newly pinned on top).
//   4. Folders (collapsible, ordered by recent activity).
//   5. Channels box (collapsed default — Speakers).
//   6. Archived row (collapsed default).
//   7. Bottom nav: Jobs + Settings.
// The + New chat button leads the fixed top band, directly under the brand row
// (spec/14 § Sidebar §8) — starting a chat is the most-reached-for action.

import { formatDateTime } from '../lib/formatDateTime.js';
import type { DragEvent, JSX, MouseEvent as ReactMouseEvent } from 'react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Pin,
  Mic,
  Plus,
  Archive,
  Copy,
  Pencil,
  PackageOpen,
  Boxes,
  RotateCcw,
  FolderPlus,
  FileText,
  Compass,
  Clock,
  Eye,
  EyeOff,
  Zap,
  ChevronLeft,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Ear,
  Phone,
  PanelRightOpen,
  Layers,
  Target,
  MailOpen,
  Check,
  MessageSquare,
} from 'lucide-react';
import { CloseIcon, DeleteIcon } from './icons.js';
import { GettingStartedCard } from './GettingStarted.js';
import {
  SPECIAL_THREAD_IDS,
  chatStatusLabel,
  folderLabels,
  type PermissionMode,
  SNOOZE_UNTIL_COMPLETE,
  isSnoozeUntilComplete,
} from '@patch/wire';
import { StatusBadge } from './StatusBadge.js';
import { CONNECT_PATH } from './ClaudeDisconnectedBanner.js';
import { ProjectSnoozeMenu } from './ProjectSnoozeMenu.js';
import { SidebarViewMenu } from './SidebarViewMenu.js';
import { SidebarSortMenu } from './SidebarSortMenu.js';
import { BatchPanel } from './BatchPanel.js';
import { deriveBadge, useChatStore } from '../stores/chatStore.js';
import { clearComposerDraft } from '../stores/composerDraftStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useBatchStore } from '../stores/batchStore.js';
import { useExperimentalFeatures, useExperimentalInbox } from '../stores/preferencesStore.js';
import { useSelectionStore } from '../stores/selectionStore.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { isKeptDraft, useDraftStore } from '../stores/draftStore.js';
import { useComposerAttachmentStore } from '../stores/composerAttachmentStore.js';
import { filesFromDataTransfer } from './Composer.js';
import { SIDEBAR_AUTO_COLLAPSE_WIDTH } from '../lib/responsiveShell.js';
import { getDesktopBridge } from '../lib/desktopBridge.js';
import { connectionSummary, hostsDown } from '../lib/connectionSummary.js';
import { api, ApiError } from '../api/rest.js';
import { duplicateChat } from '../lib/duplicateChat.js';
import type { ChatRow, DisplayBadge, SectionCounts } from '../stores/types.js';
import { formatWakeTime } from './SnoozeMenu.js';
import { StableNavigateProvider, useStableNavigate } from '../lib/useStableNavigate.js';
import { isAskOutstanding, pressAskDone, pressAskReject } from '../lib/askDone.js';
import { snoozedRowsForStore } from '../lib/snoozedRows.js';
import { folderBackPill, rowBack } from '../lib/snoozeBack.js';
import { deriveChatTitle } from '../lib/chatTitle.js';
import { applySnooze } from '../lib/snoozeApply.js';
import { useAmbiguousHostLabel, useHostName } from '../lib/hostLabel.js';
import { stripMarkdown } from '../lib/stripMarkdown.js';
import {
  chatsInProject,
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
} from '../lib/chatGroups.js';
import { navigateAfterArchive } from '../lib/archiveNav.js';
import { isNearScrollBottom } from '../lib/scrollPaging.js';
import { searchableQuery, searchHitPath } from '../lib/chatSearch.js';
import { ChatSearchField, ChatSearchResults, SearchMatchLine } from './ChatSearch.js';
import { WindowedRows } from './WindowedRows.js';
import { newChatPath } from '../lib/newChat.js';
import {
  openChatInNewWindow,
  openNewChatInNewWindow,
  openSidebarInNewWindow,
} from '../lib/newWindow.js';
import { useLayoutStore, resolvePane, focusedChatId } from '../stores/layoutStore.js';
import { GroupNumber, useGroupIndex } from './GroupNumber.js';
import {
  startVoiceNote,
  sendVoiceNote,
  promoteNoteToToggle,
  startCall,
  startVoiceCall,
  endVoiceCall,
} from '../lib/voiceController.js';
import { OpenableLink } from './OpenableLink.js';
import { ContextMenu, useContextMenu, type ContextMenuItem } from './ContextMenu.js';
import { DevSourceBadge } from './DevSourceBadge.js';
import { NotificationBell } from './NotificationBell.js';
import { useChatBadge } from './ChatStatusBadge.js';
import { shortcutLabel, shortcutTitle, useActionGlyphs } from '../lib/shortcuts.js';
import { NewChatSplit } from './NewChatSplit.js';
import { failed } from '../lib/errorCopy.js';
import { isRunning } from '../stores/types.js';

// How long a row's badge must be QUIET before we show its new value.
const BADGE_SETTLE_MS = 250;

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

// Settle the derived badge. On reconnect (WS replay + the `['chats']` React
// Query refetch racing each other) a row's `activity` can flip through a
// stale/transient value before landing on its real one — the badge would
// otherwise visibly flick, e.g. through `working`, on every reconnect even
// though nothing the user cares about changed. Hold the displayed badge
// steady until it has been quiet for BADGE_SETTLE_MS, same approach as
// mobile's `useSettledPreview` (apps/mobile/src/components/ChatRow.tsx) for
// the analogous reconnect-replay flicker on message previews.
function useSettledBadge(row: ChatRow): DisplayBadge {
  const target = useChatBadge(row)!;
  const [shown, setShown] = useState(target);
  useEffect(() => {
    if (target === shown) return;
    const t = setTimeout(() => setShown(target), BADGE_SETTLE_MS);
    return () => clearTimeout(t);
  }, [target, shown]);
  return shown;
}

export function Sidebar(props: { standalone?: boolean } = {}): JSX.Element {
  return (
    <StableNavigateProvider>
      <SidebarInner {...props} />
    </StableNavigateProvider>
  );
}

function SidebarInner({ standalone = false }: { standalone?: boolean } = {}): JSX.Element {
  const collapseGlyphs = useActionGlyphs('toggleSidebar');
  const chats = useChatStore((s) => s.chats);
  const hydrated = useChatStore((s) => s.hydrated);
  const deviceCopy = useChatStore((s) => s.deviceCopy);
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
  const activeChatId = useChatStore((s) => s.activeChatId);
  // `activeChatId` also gets set while parked on a non-chat route (e.g. the
  // Jobs skill-edit link opens a chat in the editor rail without leaving
  // `/jobs/:id`), so a row highlight driven by it alone would stay lit after
  // navigating to Jobs/Settings (spec/14 § Sidebar §7 — the bottom nav row
  // for the page you're actually on gets `active`, not a stale chat row).
  // Gate the highlight on actually being on a chat route.
  const location = useLocation();
  // The focused pane's own chat always counts, whatever the URL says: the URL
  // only follows navigations, not a click into another pane.
  const paneChatId = useLayoutStore((s) => focusedChatId(s.root, s.activePaneId));
  const highlightedChatId =
    paneChatId ?? (location.pathname.startsWith('/chats/') ? activeChatId : null);
  // Which draft (if any) the new-chat route is currently showing — highlights
  // its row in the Drafts section (spec/14 § New chat drafts).
  const [routeSearch] = useSearchParams();
  const activeDraftId = routeSearch.get('draft');
  const connection = usePresenceStore((s) => s.connection);
  const hostOnline = usePresenceStore((s) => s.hostOnline);
  const hostStates = usePresenceStore((s) => s.hosts);
  const connectedAndOnline = connection === 'connected' && hostOnline;
  // Yellow when the server link is up but a host that has connected before is
  // offline — even if another host is still online (`hostOnline` is "any").
  const anyHostDown = connection === 'connected' && hostsDown(hostStates).length > 0;
  const setSidebarCollapsed = useUiStore((s) => s.setSidebarCollapsed);
  const channelsOpen = useUiStore((s) => s.channelsOpen);
  const setChannelsOpen = useUiStore((s) => s.setChannelsOpen);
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
  const activeDevices = useVoiceStore((s) => s.activeDevices);
  // Batch mode (patch/todo.md § Features to add). The tab at the top switches
  // between the normal chat list and the batch review view. The Manager is not
  // a sidebar view — it is a chat, with everything it watches beneath it
  // (spec/14 § Manager view).
  // Manager and Batch are experimental: absent unless Settings → Experimental
  // features is on, whatever mode the batch store last persisted.
  const experimental = useExperimentalFeatures();
  const batchMode = useBatchStore((s) => s.mode) === 'batch' && experimental;
  const navigate = useNavigate();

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
  const grouping = useUiStore((s) => s.grouping);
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
              onClick={() => navigate('/settings/hosts')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') navigate('/settings/hosts');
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
          navigate(newChatPath());
        }}
        onNewWindow={() => openNewChatInNewWindow()}
      />

      {/* The sidebar's one view dropdown (spec/14 § Sidebar §1b). */}
      {batchMode ? (
        <>
          <div className="sidebar-controls">
            <SidebarViewMenu />
          </div>
          {/* Manager stays reachable from its top slot even in batch view. */}
          {experimental ? <ManagerRow row={grouped.manager} active={highlightedChatId} /> : null}
          <div className="sb-scroll" data-testid="sb-scroll">
            <BatchPanel />
          </div>
          <BottomNav />
        </>
      ) : (
        <RegularSidebar
          showSidebarSkeleton={showSidebarSkeleton}
          showCatchingUp={deviceCopy}
          view={view}
          grouped={grouped}
          onListEnter={() => setFrozenOrder(captureOrder(freshRef.current))}
          onListLeave={() => setFrozenOrder(null)}
          grouping={grouping}
          activeChatId={highlightedChatId}
          activeDraftId={activeDraftId}
          attentionOnly={attentionOnly}
          attentionEmpty={attentionEmpty}
          channelsOpen={channelsOpen}
          setChannelsOpen={setChannelsOpen}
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
          activeDevices={activeDevices}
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
  showCatchingUp,
  view,
  grouped,
  onListEnter,
  onListLeave,
  grouping,
  activeChatId,
  activeDraftId,
  attentionOnly,
  attentionEmpty,
  channelsOpen,
  setChannelsOpen,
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
  activeDevices,
  sectionCounts,
}: {
  showSidebarSkeleton: boolean;
  showCatchingUp: boolean;
  onListEnter: () => void;
  onListLeave: () => void;
  view: Grouped;
  grouped: Grouped;
  grouping: SidebarGrouping;
  activeChatId: string | null;
  activeDraftId: string | null;
  attentionOnly: boolean;
  attentionEmpty: boolean;
  channelsOpen: boolean;
  setChannelsOpen: (v: boolean) => void;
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
  activeDevices: Record<string, string>;
  sectionCounts: SectionCounts | null;
}): JSX.Element {
  const experimental = useExperimentalFeatures();
  const hydrated = useChatStore((s) => s.hydrated);
  const noChats = useChatStore((s) => Object.keys(s.chats).length === 0);
  const channelsGlyphs = useActionGlyphs('toggleChannels');
  const archivedGlyphs = useActionGlyphs('toggleArchived');
  const navigate = useNavigate();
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
  // The Channels rows as data — one entry per row the section draws, so the
  // toggle's count is `channelRows.length` rather than a hand-kept literal.
  const channelRows = useMemo(
    () => [
      {
        chatId: SPECIAL_THREAD_IDS.speakers,
        label: 'Speakers',
        row: grouped.speakers,
        deviceNames: Object.values(activeDevices),
      },
    ],
    [grouped.speakers, activeDevices],
  );
  // Channels stays out of the way until a channel has been used: a newcomer
  // has no voice device, and an empty Speakers row explains nothing. Opening
  // it (⌘2) still shows it.
  const channelsShown =
    channelsOpen ||
    channelRows.some(
      (c) => c.chatId === activeChatId || c.row?.preview != null || c.deviceNames.length > 0,
    );
  // Multi-select (spec/14 § Sidebar → Selecting multiple rows): publish the
  // DRAWN order of the selectable rows — pinned first, then each folder group,
  // top to bottom — so a shift-click resolves a range the user can actually
  // see. Anything that leaves the list leaves the selection with it.
  // While search results replace the list there are no selectable rows drawn.
  const statusGroups = useMemo(
    () => (grouping === 'status' ? groupByStatus(view.folders) : []),
    [grouping, view.folders],
  );
  const listedGroups = grouping === 'status' ? statusGroups : view.folders;
  const selectableOrder = useMemo(
    () =>
      activeSearch !== null
        ? []
        : [
            ...view.pinned,
            ...listedGroups.flatMap((f) => (collapsedFolders.includes(f.key) ? [] : f.rows)),
          ].map((c) => c.chatId),
    [view, listedGroups, collapsedFolders, activeSearch],
  );
  useEffect(() => {
    useSelectionStore.getState().setOrder(selectableOrder);
  }, [selectableOrder]);

  // Expanding Channels has to SHOW the channels (spec/14 § Sidebar → Scroll
  // regions). The section is the last thing in the scrolling band, so the rows
  // it reveals routinely render below the band's fold and the section reads as
  // empty. The browser's own focus scrolling is not enough — it brings the
  // TOGGLE into view on click, which it then parks flush against the bottom
  // edge with the list it just opened entirely underneath.
  const channelsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!channelsOpen) return;
    channelsRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [channelsOpen]);

  const hasChats = useChatStore((s) => Object.keys(s.chats).length > 0);
  return (
    <>
      {/* Manager — always-visible top slot. Not in a lifecycle view, which is
          its own list. */}
      {openKind === null && experimental ? (
        <ManagerRow row={grouped.manager} active={activeChatId} />
      ) : null}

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
              <HiddenSection hidden={grouped.hidden} activeChatId={activeChatId} />
            ) : openKind === 'archived' ? (
              <ArchivedSection archived={grouped.archived} activeChatId={activeChatId} />
            ) : openKind === 'snoozed' ? (
              <SnoozedSection snoozed={grouped.snoozed} activeChatId={activeChatId} />
            ) : openKind === 'deleted' ? (
              <DeletedSection deleted={grouped.deleted} activeChatId={activeChatId} />
            ) : (
              <AutomationsSection automations={grouped.automations} activeChatId={activeChatId} />
            )}
          </div>
        ) : activeSearch !== null ? (
          <ChatSearchResults
            query={activeSearch}
            activeChatId={activeChatId}
            section={
              openKind !== null && LIFECYCLE_SEARCH.includes(openKind)
                ? (openKind as 'hidden' | 'archived' | 'snoozed')
                : undefined
            }
            renderRow={(row, hit) => (
              <ChatRowView
                key={row.chatId}
                row={row}
                active={activeChatId === row.chatId}
                archived={row.status === 'archived'}
                to={searchHitPath(hit)}
                matchLine={<SearchMatchLine hit={hit} />}
              />
            )}
          />
        ) : (
          <>
            {/* Pinned chats — drag order, newly pinned on top. */}
            {!showSidebarSkeleton && view.pinned.length > 0 ? (
              <section className="sb-pinned" data-testid="pinned-section">
                {view.pinned.map((c) => (
                  <ChatRowView key={c.chatId} row={c} active={activeChatId === c.chatId} pinned />
                ))}
                <div className="pinned-div" />
              </section>
            ) : null}

            {/* Drafts — unsent new chats (spec/14 § New chat drafts). Switchable.
          Hidden in needs-attention mode (drafts aren't finished chats). */}
            {attentionOnly ? null : <DraftsSection activeDraftId={activeDraftId} />}

            {/* First-load skeleton (spec/14 § "loading is drawn, not implied") —
          the pinned/folder rows below would otherwise flash empty, then pop in
          once GET /api/chats resolves. Every deploy triggers this: the SPA
          reloads itself on the new bundle hash (liveUpdate.ts), which re-runs
          this fetch from cold on an otherwise-populated sidebar. */}
            {showSidebarSkeleton ? <SidebarSkeleton /> : null}
            {/* The rows above came from this device's copy; the server's list
                replaces them (spec/05 § Loading). Say so until it does. */}
            {showCatchingUp ? (
              <div className="catching-up" data-testid="sidebar-catching-up" aria-live="polite">
                Catching up…
              </div>
            ) : null}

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
                            active={activeChatId === c.chatId}
                            project={projectLabel(c.folder, c.hostId, view.folders, hostNames)}
                          />
                        ))}
                  </section>
                );
              })}
            {!showSidebarSkeleton &&
              grouping === 'project' &&
              view.folders.map(({ key, hostId, folder, rows }) => {
                const collapsed = collapsedFolders.includes(key);
                const projectName = projectLabel(folder, hostId, view.folders, hostNames);
                const backPill = folderBackPill(rows);
                return folderBasename(folder) === '' ? (
                  <section key={key} className="sb-folder" data-testid="folder-section-unfiled">
                    {rows.map((c) => (
                      <ChatRowView key={c.chatId} row={c} active={activeChatId === c.chatId} />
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
                      {backPill === null ? null : (
                        <span className="snooze-back-pill" data-testid={`folder-back-${folder}`}>
                          {backPill}
                        </span>
                      )}
                      <span className="folder-head-actions">
                        <button
                          type="button"
                          className="folder-archive-btn"
                          data-testid={`folder-new-chat-${folder}`}
                          title={`New chat in ${folder}`}
                          aria-label={`New chat in project ${projectName}`}
                          onClick={() =>
                            navigate(
                              `/chats/new?folder=${encodeURIComponent(folder)}&host=${encodeURIComponent(hostId)}`,
                            )
                          }
                        >
                          <Plus size={13} aria-hidden />
                        </button>
                        <button
                          type="button"
                          className="folder-archive-btn"
                          data-testid={`folder-archive-${folder}`}
                          title="Archive listed"
                          aria-label={`archive project ${projectName}`}
                          onClick={() => archiveProject(projectName, rows, navigate)}
                        >
                          <Archive size={13} aria-hidden />
                        </button>
                        <button
                          type="button"
                          className="folder-archive-btn"
                          data-testid={`folder-archive-all-${folder}`}
                          title="Archive all"
                          aria-label={`archive all in project ${projectName}`}
                          onClick={() => archiveAllInProject(projectName, folder, hostId, navigate)}
                        >
                          <Boxes size={13} aria-hidden />
                        </button>
                        <ProjectSnoozeMenu folder={folder} hostId={hostId} name={projectName} />
                      </span>
                    </div>
                    {collapsed
                      ? null
                      : rows.map((c) => (
                          <ChatRowView key={c.chatId} row={c} active={activeChatId === c.chatId} />
                        ))}
                  </section>
                );
              })}

            {/* The remaining collections (Recent folders, Channels, Archived,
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

                {/* Channels box — Speakers special thread (collapsed
              default). The rows are listed as data rather than written out
              twice so the toggle's count (spec/14 §5) is the length of the very
              array that renders them, and cannot drift from what expanding
              actually shows. Unlike the lifecycle sections below, this one needs
              no server count: special threads are fixed UI surfaces that are
              always listed, and `ChannelRow` draws a link even before the daemon
              has registered the thread — so the section's size is known here. */}
                {channelsShown ? (
                  <div ref={channelsRef} className={`channels ${channelsOpen ? 'open' : ''}`}>
                    <button
                      type="button"
                      className="ch-toggle"
                      data-testid="channels-toggle"
                      title={shortcutLabel(channelsGlyphs)}
                      onClick={() => setChannelsOpen(!channelsOpen)}
                    >
                      <svg viewBox="0 0 16 16" className="ch-chev" aria-hidden>
                        <path d="M5 3l5 5-5 5" />
                      </svg>
                      Channels
                      <span className="ch-count" data-testid="channels-count">
                        {channelRows.length}
                      </span>
                    </button>
                    {channelsOpen ? (
                      <div className="ch-list" data-testid="channels-list">
                        {channelRows.map((c) => (
                          <ChannelRow
                            key={c.chatId}
                            row={c.row}
                            label={c.label}
                            active={activeChatId}
                            chatId={c.chatId}
                            {...(c.deviceNames ? { deviceNames: c.deviceNames } : {})}
                          />
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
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
      <BottomNav />
    </>
  );
}

/** Bottom nav — Jobs / Settings links. Shared by the regular and batch
 *  sidebar bodies. (+ New chat lives at the TOP — spec/14 § Sidebar §8.)
 *  The active page (e.g. on `/settings`) gets the `active` class with the
 *  accent-tint background (spec/14 § Sidebar §7). */
function BottomNav(): JSX.Element {
  const location = useLocation();
  // One source for the highlight: the focused tab. The URL only decides when
  // the focused tab is not a page (it can lag the focused tab, which is how
  // Files and Pads used to light up together).
  const focusedPage = useLayoutStore((s) => {
    const pane = resolvePane(s.root, s.activePaneId);
    const tab = pane.tabs.find((t) => t.id === pane.activeTabId);
    return tab?.descriptor.kind === 'page' ? tab.descriptor.page : null;
  });
  const path = location.pathname;
  const experimentalNav = useExperimentalFeatures();
  const inboxOn = useExperimentalInbox();
  const section = (pages: string[], prefix: string): boolean =>
    focusedPage !== null ? pages.includes(focusedPage) : path.startsWith(prefix);
  const filesActive = focusedPage === 'host-files';
  const onPads = section(['pads', 'pad', 'new-pad'], '/pads');
  const onJobs = section(['jobs', 'job'], '/jobs');
  const onSettings = section(['settings'], '/settings');
  const onTriage = section(['triage'], '/triage');
  const onInbox = section(['inbox'], '/inbox');
  // Below the breakpoint the sidebar is a drawer over the page: picking a page
  // from here must dismiss it or the page opens hidden behind it. Modified
  // clicks open a new window and leave this one as it was; the standalone
  // sidebar window has nothing to collapse.
  const closeDrawerAfterPick = (e: ReactMouseEvent<HTMLElement>): void => {
    if (e.metaKey || e.ctrlKey) return;
    if (window.innerWidth >= SIDEBAR_AUTO_COLLAPSE_WIDTH) return;
    const row = (e.target as HTMLElement).closest('.nav-row');
    if (row === null) return;
    if (row.closest('.sidebar-window') !== null) return;
    useUiStore.getState().setSidebarCollapsed(true);
  };
  return (
    <>
      <nav className="sb-bottom" data-testid="bottom-nav" onClick={closeDrawerAfterPick}>
        <div className="nav-tabs" data-testid="nav-tabs">
          {experimentalNav && (
            <button
              type="button"
              className={`nav-row ${filesActive ? 'active' : ''}`}
              data-testid="nav-files"
              onClick={() =>
                useLayoutStore.getState().openTab({ kind: 'page', page: 'host-files' })
              }
            >
              Files
            </button>
          )}
          {experimentalNav && (
            <OpenableLink
              to="/triage"
              opens={{ kind: 'page', page: 'triage' }}
              className={`nav-row ${onTriage ? 'active' : ''}`}
              data-testid="nav-triage"
            >
              Triage
            </OpenableLink>
          )}
          {inboxOn && (
            <OpenableLink
              to="/inbox"
              opens={{ kind: 'page', page: 'inbox' }}
              className={`nav-row ${onInbox ? 'active' : ''}`}
              data-testid="nav-inbox"
            >
              Inbox
            </OpenableLink>
          )}
          <OpenableLink
            to="/pads"
            opens={{ kind: 'page', page: 'pads' }}
            className={`nav-row ${onPads ? 'active' : ''}`}
            data-testid="nav-pads"
          >
            Pads
          </OpenableLink>
          <OpenableLink
            to="/jobs"
            opens={{ kind: 'page', page: 'jobs' }}
            className={`nav-row ${onJobs ? 'active' : ''}`}
            data-testid="nav-jobs"
          >
            Jobs
          </OpenableLink>
          <OpenableLink
            to="/settings"
            opens={{ kind: 'page', page: 'settings' }}
            className={`nav-row ${onSettings ? 'active' : ''}`}
            data-testid="nav-settings"
          >
            Settings
          </OpenableLink>
        </div>
      </nav>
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
export function ArchivedSection({
  archived,
  activeChatId,
}: {
  archived: ChatRow[];
  activeChatId: string | null;
}): JSX.Element {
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
          renderItem={(c) => (
            <ChatRowView key={c.chatId} row={c} active={activeChatId === c.chatId} archived />
          )}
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
function ManagerRow({ row, active }: { row: ChatRow | null; active: string | null }): JSX.Element {
  if (!row) {
    return (
      <div className="sb-row special" data-testid="manager-row-empty" title="Manager">
        <Compass className="manager-glyph" data-testid="manager-glyph" size={16} aria-hidden />
        <span className="name">Manager</span>
      </div>
    );
  }
  return <ChatRowView row={row} active={active === row.chatId} special />;
}

/**
 * A Channels-section row for a passive-mirror special thread (Speakers).
 * Renders a link to the thread when it exists; falls back to a
 * static label before the host has registered it. Uses a fixed label (not
 * the host's lowercase folder name) per spec/06 ## Sidebar placement.
 */
function ChannelRow({
  row,
  label,
  active,
  chatId,
  deviceNames,
}: {
  row: ChatRow | null;
  label: string;
  active: string | null;
  chatId: string;
  /**
   * For the Speakers row only: user-given names of any voice devices currently
   * mid-session. Each renders a "🎙 <name>" pill on the right (spec/14 ## Sidebar).
   */
  deviceNames?: string[];
}): JSX.Element {
  const pill =
    deviceNames && deviceNames.length > 0 ? (
      <span className="ch-meta" data-testid={`channel-device-pill-${chatId}`}>
        {deviceNames.map((name) => (
          <span key={name} className="device-pill">
            🎙 {name}
          </span>
        ))}
      </span>
    ) : null;
  if (!row) {
    // Special threads always exist host-side; the row may just not have
    // loaded yet. Still render a LINK to the known stable chatId so the channel
    // is clickable rather than dead text.
    return (
      <OpenableLink
        to={`/chats/${chatId}`}
        opens={{ kind: 'chat', chatId }}
        className={`ch-row ${active === chatId ? 'active' : ''}`}
        data-testid={`channel-row-${chatId}`}
      >
        <span className="ch-name">{label}</span>
        {pill}
      </OpenableLink>
    );
  }
  const badge = deriveBadge(row);
  const cls = [
    'ch-row',
    active ? 'active' : '',
    badge === 'read' ? 'is-read' : '',
    row.disabled ? 'is-thread-disabled' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <OpenableLink
      to={`/chats/${row.chatId}`}
      opens={{ kind: 'chat', chatId: row.chatId }}
      className={cls}
      data-testid={`channel-row-${chatId}`}
    >
      <StatusBadge
        badge={badge}
        pendingWake={row.pendingWake}
        failureReason={row.lastError?.message ?? null}
      />
      <span className="ch-name">{label}</span>
      {pill}
    </OpenableLink>
  );
}

/**
 * Recent folders (spec/14 § Sidebar → Recent folders, E6). Each row is an entry
 * point to start a new chat in that folder — clicking navigates to the new-chat
 * view with the folder preselected. The × forgets the folder (removes it from
 * the list). Folders whose chats are all archived still appear here.
 */
function RecentFolders({
  folders,
  shownProjects,
  hostNames,
  onForget,
}: {
  folders: Array<{ key: string; hostId: string; folder: string }>;
  shownProjects: Array<{ folder: string; hostId: string }>;
  hostNames: Record<string, string>;
  onForget: (key: string) => void;
}): JSX.Element | null {
  const navigate = useNavigate();
  // Show just the folder NAME; only two recents that share a basename grow a
  // disambiguating parent segment (spec/14 § Recent folders — todo "recent
  // should just show folder name, extra only if needed for disambiguation").
  // A project on another host with the same name also gets the host's name, as
  // in the project headers (spec/04 § Name).
  // Parent segments only separate paths on the SAME host; the host name
  // separates the rest.
  const labels = folders
    .map((f) => {
      const sameHost = folders.filter((o) => o.hostId === f.hostId).map((o) => o.folder);
      return folderLabels(sameHost)[sameHost.indexOf(f.folder)]!;
    })
    .map((label, i) => {
      const { hostId, folder } = folders[i]!;
      const base = folderBasename(folder);
      const ambiguous = [...folders, ...shownProjects].some(
        (g) => g.hostId !== hostId && folderBasename(g.folder) === base,
      );
      return ambiguous ? `${label} (${(hostNames[hostId] ?? hostId).trim()})` : label;
    });
  if (folders.length === 0) return null;
  return (
    <section className="sb-recent-folders" data-testid="recent-folders">
      {/* User-facing copy calls a folder a PROJECT (spec/14 §4b) — the heading is
          "Recent projects", never "Recent folders". */}
      <div className="folder-head">Recent projects</div>
      {folders.map(({ key, hostId, folder }, i) => (
        <div className="recent-folder-row" data-testid={`recent-folder-${folder}`} key={key}>
          <button
            type="button"
            className="recent-folder-start"
            data-testid={`recent-folder-start-${folder}`}
            title={`New chat in ${folder}`}
            onClick={() =>
              navigate(
                `/chats/new?folder=${encodeURIComponent(folder)}&host=${encodeURIComponent(hostId)}`,
              )
            }
          >
            <FolderPlus size={14} aria-hidden />
            <span className="recent-folder-name">{labels[i]}</span>
          </button>
          <button
            type="button"
            className="recent-folder-forget"
            data-testid={`recent-folder-forget-${folder}`}
            aria-label={`forget folder ${folder}`}
            title="Forget this folder"
            onClick={() => onForget(key)}
          >
            <CloseIcon size={16} />
          </button>
        </div>
      ))}
    </section>
  );
}

/**
 * Deleted (soft-delete) list (spec/04 § Lifecycle → E5). Lazily folds the
 * soft-deleted chats into the store the first time it opens (the cold-start
 * roster excludes them). Each row can be restored back to the active list.
 */
export function DeletedSection({
  deleted,
  activeChatId,
}: {
  deleted: ChatRow[];
  activeChatId: string | null;
}): JSX.Element {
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
          renderItem={(c) => (
            <ChatRowView key={c.chatId} row={c} active={activeChatId === c.chatId} deleted />
          )}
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
export function HiddenSection({
  hidden,
  activeChatId,
}: {
  hidden: ChatRow[];
  activeChatId: string | null;
}): JSX.Element {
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
          renderItem={(c) => (
            <ChatRowView key={c.chatId} row={c} active={activeChatId === c.chatId} hidden />
          )}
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
export function SnoozedSection({
  snoozed,
  activeChatId,
}: {
  snoozed: ChatRow[];
  activeChatId: string | null;
}): JSX.Element {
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
          renderItem={(c) => (
            <ChatRowView key={c.chatId} row={c} active={activeChatId === c.chatId} snoozed />
          )}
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
export function AutomationsSection({
  automations,
  activeChatId,
}: {
  automations: ChatRow[];
  activeChatId: string | null;
}): JSX.Element {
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
          renderItem={(c) => (
            <ChatRowView key={c.chatId} row={c} active={activeChatId === c.chatId} automations />
          )}
        />
      )}
    </section>
  );
}

/**
 * Drafts section (spec/14 § New chat drafts) — unsent new chats the user has
 * text in but hasn't sent. Only drafts with actual text show (a blank just-
 * opened draft isn't clutter). Clicking a row reopens that draft; × discards.
 */
function DraftsSection({ activeDraftId }: { activeDraftId: string | null }): JSX.Element | null {
  const drafts = useDraftStore((s) => s.drafts);
  const order = useDraftStore((s) => s.order);
  const removeDraft = useDraftStore((s) => s.remove);
  // Re-render when a draft gains or loses its attachments.
  const attachments = useComposerAttachmentStore((s) => s.byKey);
  const rows = order
    .map((id) => drafts[id])
    .filter((d): d is NonNullable<typeof d> => !!d && isKeptDraft(d));

  // A saved draft appears without the user expanding anything, and the band it
  // appears in may well be scrolled away from its top (opening Channels leaves
  // it there), which put the new row above the fold — indistinguishable from
  // the draft not having saved. Bring it into view when — and only when — a
  // draft id that wasn't listed before shows up: this section re-renders on
  // every keystroke, and none of those may move the list.
  //
  // The HEADER is the anchor, not the section: enough drafts and the section is
  // taller than the band, so scrolling the section can only ever align one of
  // its edges. A new draft leads the list (`draftStore.create` prepends), so
  // the header's edge is the one that puts both it and the new row on screen.
  const headRef = useRef<HTMLDivElement>(null);
  const listedRef = useRef<string[] | null>(null);
  const listed = rows.map((d) => d.id).join('\u0000');
  useEffect(() => {
    const ids = listed === '' ? [] : listed.split('\u0000');
    const before = listedRef.current;
    listedRef.current = ids;
    // First render lists what was already there — nothing has "appeared".
    if (before === null) return;
    if (!ids.some((id) => !before.includes(id))) return;
    headRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [listed]);

  if (rows.length === 0) return null;
  return (
    <section className="sb-folder" data-testid="drafts-section">
      <div className="folder-head" ref={headRef}>
        Drafts
      </div>
      {rows.map((d) => {
        const text = d.text.trim() || (attachments[d.id]?.[0]?.name ?? '');
        const chars = Array.from(text);
        const title = chars.length > 42 ? `${chars.slice(0, 42).join('')}…` : text;
        return (
          <Link
            key={d.id}
            to={`/chats/new?draft=${encodeURIComponent(d.id)}`}
            className={`sb-row draft-row ${activeDraftId === d.id ? 'active' : ''}`}
            data-testid={`draft-row-${d.id}`}
          >
            <FileText size={14} aria-hidden className="draft-glyph" />
            <span className="name">{title}</span>
            {d.failure ? (
              <span className="preview draft-failed" data-testid={`draft-failed-${d.id}`}>
                Failed · {d.failure.sentence}
              </span>
            ) : d.folder ? (
              <span className="preview">{d.folder.split('/').filter(Boolean).slice(-1)[0]}</span>
            ) : null}
            <span className="row-when">
              <button
                type="button"
                className="pin-btn draft-discard"
                data-testid={`draft-discard-${d.id}`}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  // The files attached to it go too (nothing orphaned on disk).
                  useComposerAttachmentStore
                    .getState()
                    .discardAll(d.id, { kind: 'new-chat-draft', draftId: d.id });
                  removeDraft(d.id);
                }}
                title="Discard draft"
                aria-label="Discard draft"
              >
                <CloseIcon size={16} />
              </button>
            </span>
          </Link>
        );
      })}
    </section>
  );
}

const ChatRowView = memo(function ChatRowView({
  row,
  active,
  pinned,
  special,
  archived,
  deleted,
  snoozed,
  hidden,
  automations,
  project,
  to,
  matchLine,
  onOpened,
}: {
  row: ChatRow;
  /** Search results (spec/14 § Chat search): open at the matched message, not just the chat. */
  to?: string;
  /** Search results: the matched snippet, drawn as the row's secondary line. */
  matchLine?: JSX.Element | null;
  /** Search results: called when the row opens its chat, to clear the search. */
  onOpened?: () => void;
  /** Project name shown under the title when rows are grouped by status. */
  project?: string;
  /** Whether this row is the open chat. A boolean, not the open id, so a switch re-renders two rows rather than all of them. */
  active: boolean;
  pinned?: boolean;
  special?: boolean;
  /** Expanded archived rows are NOT greyed (spec/14 ## Greying rules). */
  archived?: boolean;
  /** Rows in the Deleted section — show a Restore action instead of archive. */
  deleted?: boolean;
  /** Rows in the Snoozed section — show the wake time + an Unsnooze control. */
  snoozed?: boolean;
  /** Rows in the Hidden section — show an Unhide control (spec/04 § Hidden). */
  hidden?: boolean;
  /**
   * True while this chat is archived but held in place (the undo window): the
   * row stays drawn, greyed, with an Undo chip in place of the archive chip.
   */
  /** The archive chip was clicked — hold this chat's row in place. */
  /** Release the hold: Undo was clicked, or the archive failed. */
  /**
   * Rows in the Automations section (spec/14 § Sidebar) — a duplicate view of
   * a chat that also lives elsewhere (often Hidden), not a distinct list
   * of its own, so it never takes part in multi-select.
   */
  automations?: boolean;
}): JSX.Element {
  // Includes the unread-notification lift (spec/09 § Notification log), shared
  // with every other surface through `useChatBadge`.
  const badge = useSettledBadge(row);
  const goalMet = row.goal === null && row.lastGoal?.outcome === 'met';
  const hostLabel = useAmbiguousHostLabel(row);
  // The server's status in words (spec/05 § Chat status), shared with the phone and the CLI.
  const hostName = useHostName(row.hostId);
  const statusLabel = chatStatusLabel(row.chatStatus, hostName);
  // Stable and context-free: a row must not re-render just because the location changed.
  const navigate = useStableNavigate();
  const menu = useContextMenu();
  // Multi-select (spec/14 § Sidebar → Selecting multiple rows). Only ordinary
  // list rows take part: special threads, and the Archived/Deleted/Automations
  // sections, aren't things you bulk-archive.
  const selectable = !special && !archived && !deleted && !snoozed && !hidden && !automations;
  // A working-mode session open ON THIS ROW's chat — the control then ends it.
  const handsFreeOpen = useVoiceStore(
    (s) => s.call !== null && s.call.chatId === row.chatId && s.call.mode === 'hands-free',
  );
  const isSelected = useSelectionStore((s) => s.selected.includes(row.chatId));
  // spec/04 § Name: title is the AI-generated name; until it lands, the folder
  // basename, then "New chat" (never the raw ULID or first message).
  // The sidebar shows PLAIN text — strip markdown so a reply full of `**`, `|`,
  // `#` etc. doesn't render as raw syntax in the title/preview.
  // The Manager special row always reads as a clean, capitalized "Manager"
  // rather than the host's lowercase folder-name, so its identity is legible.
  const title = special ? 'Manager' : stripMarkdown(deriveChatTitle(row.name));
  // Updates/todo: the message-snippet preview is dropped from the main chat
  // list — ordinary rows read as the AI title alone. The snippet is only kept
  // where a row would otherwise be unidentifiable: archived rows, which have no
  // live title and which the archived filter matches on. Everywhere else there
  // is no secondary line.
  const rawPreview = archived ? row.preview : null;
  const preview = rawPreview ? stripMarkdown(rawPreview) : null;
  // spec/04 § Snooze → Back: a chat back from a snooze carries an inset and, if
  // it did anything, a line saying what.
  const back = snoozed || archived || deleted || hidden ? null : rowBack(row);
  const groupNum = useGroupIndex(row.chatId) !== null;
  const cls = [
    'sb-row',
    back ? 'snooze-back-row' : '',
    pinned ? 'pinned' : '',
    special ? 'special' : '',
    // spec/06 § Disabled — a turned-off special thread greys out in the
    // sidebar the same way an archived row does, so it reads as "off" at a
    // glance rather than looking like every other live thread.
    row.disabled ? 'is-thread-disabled' : '',
    // A deleted row has no `.row-tools` (its only action is the inline Restore
    // inside `.row-when`), so it opts OUT of the hover overlay that hides the
    // time under the tools — spec/14 § Row tools.
    deleted || snoozed || hidden ? 'deleted' : '',
    active ? 'active' : '',
    isSelected ? 'selected' : '',
    badge === 'read' && !archived ? 'is-read' : '',
    statusLabel && !special && !archived && !deleted ? `is-state state-${statusLabel.kind}` : '',
  ]
    .filter(Boolean)
    .join(' ');

  // Voice-note gesture disambiguation (spec/07 ## Voice-input modes — mode 1):
  // a quick TAP and a press-and-HOLD share the same control but mean different
  // things. We start a PTT note on press; on release within TAP_MS it was a tap
  // → promote to a sustained toggle session (⏎ sends / Esc cancels). A longer
  // hold stays PTT → release sends. A second tap while already in a toggle
  // session sends it.
  const TAP_MS = 250;
  const pressAt = useRef<number | null>(null);

  // The row's management actions. Each is a plain no-argument function so the
  // hover tool and the right-click menu item run exactly the same code — the
  // two affordances can never drift apart into two behaviours.
  function applyArchive(): void {
    const next = !archived; // archived rows un-archive; active rows archive.
    if (next) navigateAfterArchive(navigate, [row.chatId]);
    useChatStore.getState().setArchived(row.chatId, next);
    void api.archiveChat(row.chatId, next).catch((err) => {
      // A 404 means the server holds no such chat: the row is a ghost drawn
      // from a stray event (e.g. a chat.error for an id that never existed).
      // Reverting would leave it stuck in the sidebar forever; drop it.
      if (err instanceof ApiError && err.status === 404) {
        useChatStore.getState().retractChat(row.chatId);
        return;
      }
      useChatStore.getState().setArchived(row.chatId, !next);
      useUiStore.getState().pushError(failed('archive'), undefined, (err as Error).message);
    });
  }

  function handleArchive(e: ReactMouseEvent): void {
    // Don't navigate into the chat — this is a sidebar-only management action.
    e.preventDefault();
    e.stopPropagation();
    applyArchive();
  }

  // E4: the sidebar pin control toggles pinned state — optimistic flip + REST
  // POST (fires `chat.pin_request` host-side), reverting on failure. This is
  // the same wire path the chat-header kebab uses; the sidebar affordance was
  // previously a dead marker.
  function applyPin(): void {
    const was = row.pinned;
    useChatStore.getState().setPinned(row.chatId, !was);
    void api.pinChat(row.chatId, !was).catch((err) => {
      useChatStore.getState().setPinned(row.chatId, was);
      useUiStore.getState().pushError(failed('pin'), undefined, (err as Error).message);
    });
  }

  function handlePin(e: ReactMouseEvent): void {
    e.preventDefault();
    e.stopPropagation();
    applyPin();
  }

  // E5: restore a soft-deleted chat back to the active list.
  function applyRestore(): void {
    useChatStore.getState().setDeleted(row.chatId, false);
    void api.restoreChat(row.chatId).catch((err) => {
      useChatStore.getState().setDeleted(row.chatId, true);
      useUiStore.getState().pushError(failed('restore'), undefined, (err as Error).message);
    });
  }

  function handleRestore(e: ReactMouseEvent): void {
    e.preventDefault();
    e.stopPropagation();
    applyRestore();
  }

  // spec/04 § Snooze: bring a snoozed chat back now. Optimistic clear + POST,
  // reverting on failure (NO FALLBACK) — same shape as archive/pin/restore.
  function applyUnsnooze(): void {
    const was = row.snoozedUntil;
    useChatStore.getState().setSnoozed(row.chatId, null);
    void api.snoozeChat(row.chatId, null).catch((err) => {
      useChatStore.getState().setSnoozed(row.chatId, was);
      useUiStore.getState().pushError(failed('unsnooze'), undefined, (err as Error).message);
    });
  }

  function handleUnsnooze(e: ReactMouseEvent): void {
    e.preventDefault();
    e.stopPropagation();
    applyUnsnooze();
  }

  // spec/04 § Hidden: Unhide — move a hidden chat into the active list without
  // sending anything. Optimistic clear + POST, reverting on failure (NO
  // FALLBACK) — same shape as unsnooze.
  function applyShow(): void {
    useChatStore.getState().setHidden(row.chatId, false);
    void api.hideChat(row.chatId, false).catch((err) => {
      useChatStore.getState().setHidden(row.chatId, true);
      useUiStore.getState().pushError(failed('show'), undefined, (err as Error).message);
    });
  }

  function handleShow(e: ReactMouseEvent): void {
    e.preventDefault();
    e.stopPropagation();
    applyShow();
  }

  // Hide from the menu: optimistic set + POST, reverting on failure (NO
  // FALLBACK) — the mirror of applyShow.
  function applyHide(): void {
    useChatStore.getState().setHidden(row.chatId, true);
    void api.hideChat(row.chatId, true).catch((err) => {
      useChatStore.getState().setHidden(row.chatId, false);
      useUiStore.getState().pushError(failed('hide'), undefined, (err as Error).message);
    });
  }

  // Rename from the menu: same stored-name seeding and optimistic write as the
  // chat header's rename (committing the derived `title` would promote a folder
  // basename into a real name). Empty clears the name back to the derived one.
  async function applyRename(): Promise<void> {
    const value = await useUiStore.getState().prompt({
      title: 'Rename chat',
      initialValue: row.name ?? '',
      confirmLabel: 'Rename',
    });
    if (value === null) return;
    const next = value.trim() === '' ? null : value.trim();
    if (next === row.name) return;
    const previous = row.name;
    useChatStore.getState().setName(row.chatId, next);
    void api.renameChat(row.chatId, next).catch((err) => {
      useChatStore.getState().setName(row.chatId, previous);
      useUiStore.getState().pushError(failed('rename'), undefined, (err as Error).message);
    });
  }

  // Set / edit / clear the chat goal — the same REST mutation as `/goal` and the
  // chat header's "Set goal". The input is seeded with the current goal; empty
  // clears it. Optimistic, reverting + toasting on failure (NO FALLBACK).
  async function applySetGoal(): Promise<void> {
    const value = await useUiStore.getState().prompt({
      title: 'Set goal',
      initialValue: row.goal ?? '',
      confirmLabel: 'Set goal',
    });
    if (value === null) return;
    const next = value.trim() === '' ? null : value.trim();
    const previous = row.goal ?? null;
    if (next === previous) return;
    useChatStore.getState().setGoal(row.chatId, next);
    void api.setGoal(row.chatId, next).catch((err) => {
      useChatStore.getState().setGoal(row.chatId, previous);
      useUiStore.getState().pushError(failed('setting goal'), undefined, (err as Error).message);
    });
  }

  // Recoverable soft-delete (spec/04 § Lifecycle) behind the same confirm the
  // chat header asks for — the chat moves to Deleted and can be restored.
  async function applyDelete(): Promise<void> {
    const ok = await useUiStore.getState().confirm({
      title: 'Delete chat',
      message: `Delete chat "${title}"? It moves to Deleted and can be restored from the sidebar.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    useChatStore.getState().setDeleted(row.chatId, true);
    void api.deleteChat(row.chatId).catch((err) => {
      useChatStore.getState().setDeleted(row.chatId, false);
      useUiStore.getState().pushError(failed('delete'), undefined, (err as Error).message);
    });
  }

  // spec/14 § Row context menu — the row's actions at the pointer. Deliberately
  // the actions that already exist on the row or in the chat header, so the
  // menu is a way of REACHING them on a chat you have not opened rather than a
  // second set of behaviours.
  function contextItems(): ContextMenuItem[] {
    // Right-clicking a row inside a multi-selection acts on the whole selection.
    const selection = useSelectionStore.getState().selected;
    if (selectable && selection.length > 1 && selection.includes(row.chatId)) {
      return bulkContextItems(selection, navigate);
    }
    if (deleted) {
      return [
        {
          id: 'restore',
          label: 'Restore',
          icon: <RotateCcw size={14} aria-hidden />,
          run: applyRestore,
        },
      ];
    }
    const items: ContextMenuItem[] = [];
    if (hidden) {
      items.push({
        id: 'show',
        label: 'Unhide',
        icon: <Eye size={14} aria-hidden />,
        run: applyShow,
      });
    }
    if (snoozed) {
      items.push({
        id: 'unsnooze',
        label: 'Unsnooze',
        icon: <Clock size={14} aria-hidden />,
        run: applyUnsnooze,
      });
    }
    items.push(
      {
        id: 'open-here',
        label: 'Open here',
        icon: <Layers size={14} aria-hidden />,
        run: () => useLayoutStore.getState().showChat(row.chatId),
      },
      {
        id: 'open-new-group',
        label: 'Open in new group',
        icon: <PanelRightOpen size={14} aria-hidden />,
        run: () => useLayoutStore.getState().showChat(row.chatId, { newGroup: true }),
      },
      {
        id: 'open-new-window',
        label: 'Open in new window',
        icon: <ExternalLink size={14} aria-hidden />,
        run: () => openChatInNewWindow(row.chatId),
      },
      {
        id: 'rename',
        label: 'Rename',
        icon: <Pencil size={14} aria-hidden />,
        run: () => void applyRename(),
      },
      {
        id: 'duplicate',
        label: 'Duplicate chat',
        icon: <Copy size={14} aria-hidden />,
        run: () => void duplicateChat(row),
      },
      ...(row.lastSeq >= 0 && (row.lastMessageSeq ?? row.lastSeq) <= row.lastReadSeq
        ? [
            {
              id: 'mark-unread',
              label: 'Mark as unread',
              icon: <MailOpen size={14} aria-hidden />,
              run: () => useChatStore.getState().markUnread(row.chatId),
            },
          ]
        : []),
      ...(isAskOutstanding(row)
        ? [
            {
              id: 'ask-done',
              label: 'Action done',
              icon: <Check size={14} aria-hidden />,
              run: () => pressAskDone(row.chatId),
            },
            {
              id: 'ask-reject',
              label: 'Reject action',
              icon: <CloseIcon size={14} aria-hidden />,
              run: () => pressAskReject(row.chatId),
            },
          ]
        : []),
      {
        id: 'pin',
        label: row.pinned ? 'Unpin' : 'Pin',
        icon: <Pin size={14} aria-hidden />,
        run: applyPin,
      },
      {
        id: 'set-goal',
        label: row.goal ? 'Edit goal' : 'Set goal',
        icon: <Target size={14} aria-hidden />,
        run: () => void applySetGoal(),
      },
      ...(snoozed
        ? []
        : [
            {
              id: 'snooze',
              label: 'Snooze',
              icon: <Clock size={14} aria-hidden />,
              run: () =>
                useUiStore.getState().openSnoozeSheet({ kind: 'chat', chatId: row.chatId }),
            },
          ]),
      ...(snoozed || !(isRunning(row) || row.goal !== null)
        ? []
        : [
            {
              id: 'snooze-until-done',
              label: 'Snooze until done',
              icon: <Clock size={14} aria-hidden />,
              run: () =>
                applySnooze({
                  targets: [row],
                  until: SNOOZE_UNTIL_COMPLETE,
                  name: stripMarkdown(deriveChatTitle(row.name)),
                  isProject: false,
                  navigate,
                }),
            },
          ]),
      ...(hidden
        ? []
        : [
            {
              id: 'hide',
              label: 'Hide',
              icon: <EyeOff size={14} aria-hidden />,
              run: applyHide,
            },
          ]),
      {
        id: 'archive',
        label: archived ? 'Unarchive' : 'Archive',
        icon: archived ? <PackageOpen size={14} aria-hidden /> : <Archive size={14} aria-hidden />,
        run: applyArchive,
      },
      {
        id: 'delete',
        label: 'Delete',
        icon: <DeleteIcon size={14} />,
        danger: true,
        run: () => void applyDelete(),
      },
    );
    return items;
  }

  // Row click — plain vs shift (spec/14 § Sidebar → Selecting multiple rows).
  // A plain click navigates as ever AND becomes the selection anchor, clearing
  // any selection. A shift-click never navigates: it range-selects from the
  // anchor. `preventDefault` here is what stops the router (and, without the
  // app-wide guard, the browser's own same-origin page load) acting on it.
  function handleRowClick(e: ReactMouseEvent): void {
    // ⌘/Ctrl-click opens the chat in a new window and leaves this one alone.
    if (e.metaKey || e.ctrlKey) {
      e.preventDefault();
      openChatInNewWindow(row.chatId);
      return;
    }
    if (e.shiftKey) {
      e.preventDefault();
      if (selectable) useSelectionStore.getState().extendTo(row.chatId);
      return;
    }
    if (selectable) useSelectionStore.getState().anchorAt(row.chatId);
    else useSelectionStore.getState().clear();
    // Shows the chat in a group (spec/14 § Groups): focuses the group already
    // showing it, else switches the focused group to it. Called directly
    // rather than left to the `<Link>` the row already is, because react-router
    // only re-runs `ChatPaneRoute`'s own effect when the PATH actually changes,
    // and clicking a chat whose group is not focused must still focus it.
    useLayoutStore.getState().showChat(row.chatId);
    onOpened?.();
  }

  // Middle-click opens the chat in a new group beside the focused one (spec/14
  // § Groups), instead of the browser's own default of a new window/tab on the
  // anchor's href.
  function handleRowAuxClick(e: ReactMouseEvent): void {
    if (e.button !== 1) return;
    e.preventDefault();
    useLayoutStore.getState().showChat(row.chatId, { newGroup: true });
  }

  // spec/14 § Copy: the row name ellipsises at rest and clips harder still while
  // hovered (the row tools take the slot), so the full title is always carried
  // as the row's tooltip. That is a VALUE, not an explanation, and it is the
  // only tooltip a row gets.
  const manualSort = useUiStore((s) => s.chatSort === 'manual');
  const reorderable =
    (manualSort || pinned) && !special && !archived && !deleted && !snoozed && !hidden && !to;
  const [dropOver, setDropOver] = useState(false);
  // Any chat row can be dragged onto a group or into the gap between groups
  // (spec/14 § Groups); a manually sorted row also takes drops from its siblings.
  // A file dragged from the desktop onto a row attaches to that chat's draft
  // without opening it (same upload path as the composer's own drop).
  const fileDroppable = !special && !deleted && !to;
  const dragProps = {
    draggable: true,
    onDragStart: (e: DragEvent) => {
      e.dataTransfer.setData('application/x-patch-chat', row.chatId);
      e.dataTransfer.effectAllowed = 'move';
    },
    onDragOver: (e: DragEvent) => {
      if (fileDroppable && Array.from(e.dataTransfer.types).includes('Files')) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        setDropOver(true);
        return;
      }
      if (!reorderable || !e.dataTransfer.types.includes('application/x-patch-chat')) return;
      e.preventDefault();
      setDropOver(true);
    },
    onDragLeave: () => setDropOver(false),
    onDrop: (e: DragEvent) => {
      if (fileDroppable && Array.from(e.dataTransfer.types).includes('Files')) {
        e.preventDefault();
        setDropOver(false);
        void filesFromDataTransfer(e.dataTransfer).then((files) => {
          if (files.length === 0) return;
          useComposerAttachmentStore
            .getState()
            .attach(row.chatId, { kind: 'chat', chatId: row.chatId }, files);
        });
        return;
      }
      if (!reorderable) return;
      e.preventDefault();
      setDropOver(false);
      const dragId = e.dataTransfer.getData('application/x-patch-chat');
      if (dragId === '' || dragId === row.chatId) return;
      const section = (e.currentTarget as HTMLElement).closest('.sb-folder');
      if (section === null) throw new Error('manual reorder: row is outside a project section');
      const siblings = Array.from(section.querySelectorAll('[data-testid^="chat-row-"]')).map(
        (el) => (el.getAttribute('data-testid') as string).slice('chat-row-'.length),
      );
      if (!siblings.includes(dragId)) return; // dragged in from another project
      useUiStore.getState().moveChatManual(siblings, dragId, row.chatId);
    },
  };
  return (
    <>
      <Link
        to={to ?? `/chats/${row.chatId}`}
        className={dropOver ? `${cls} drop-target` : cls}
        data-testid={`chat-row-${row.chatId}`}
        {...dragProps}
        onClick={handleRowClick}
        onAuxClick={handleRowAuxClick}
        {...(selectable ? { 'aria-selected': isSelected } : {})}
        {...(special
          ? {}
          : {
              onContextMenu: (e: ReactMouseEvent) => {
                // A right-click outside the selection is about that row alone.
                if (!isSelected) useSelectionStore.getState().clear();
                menu.openAt(e);
              },
            })}
        title={title}
      >
        {special ? (
          <Compass className="manager-glyph" data-testid="manager-glyph" size={16} aria-hidden />
        ) : badge === 'signin' ? (
          // Waiting for sign-in carries its Sign in action on the row too
          // (spec/05 § Chat status): the badge itself goes to the sign-in,
          // so the row keeps its three-column shape.
          <button
            type="button"
            className="row-signin"
            data-testid={`row-signin-${row.chatId}`}
            aria-label="Sign in"
            title="Sign in"
            onClick={(e) => {
              e.stopPropagation();
              navigate(CONNECT_PATH);
            }}
          >
            <StatusBadge badge={badge} pendingWake={null} failureReason={null} />
          </button>
        ) : (
          <StatusBadge
            badge={badge}
            pendingWake={row.pendingWake}
            failureReason={row.lastError?.message ?? null}
            statusKind={statusLabel?.kind ?? null}
          />
        )}
        {/* spec/04 § Goals, spec/14 § Sidebar § Row marks — the goal marker is
          the ONLY mark that sits beside the title. The status column already
          says what the turn is doing, and the pin is read from the top-right
          slot (`.when-pin`), so a row never stacks more than one glyph before
          its name. The marker renders INSIDE `.name`'s own cell: the row is a
          3-column grid (badge · name · top-right slot) with no column for an
          extra sibling, so a sibling marker gets auto-placed into the name's
          cell and shoves `.name` into an implicit next row. Only a goal row
          takes the nested shape — an ordinary row keeps the plain text node. */}
        {row.goal !== null || goalMet ? (
          <span className="name has-marks">
            <span className="name-text">{title}</span>
            <span
              className={goalMet ? 'goal-marker is-met' : 'goal-marker'}
              data-testid={`goal-marker-${row.chatId}`}
              data-goal-state={goalMet ? 'met' : 'working'}
              title={goalMet ? `Goal met: ${row.lastGoal?.condition}` : `Goal: ${row.goal}`}
            >
              <Target size={12} aria-label={goalMet ? 'goal met' : 'working toward a goal'} />
            </span>
            <GroupNumber chatId={row.chatId} />
          </span>
        ) : (
          <span className={groupNum ? 'name has-onscreen' : 'name'}>
            {groupNum ? <span className="name-text">{title}</span> : title}
            <GroupNumber chatId={row.chatId} />
          </span>
        )}
        {project ? (
          <span className="preview" data-testid={`row-project-${row.chatId}`}>
            {project}
          </span>
        ) : null}
        {statusLabel && !special && !archived && !deleted ? (
          <span
            className={`preview status-label is-${statusLabel.kind}`}
            data-testid={`row-status-${row.chatId}`}
          >
            {statusLabel.text}
          </span>
        ) : preview ? (
          <span className="preview" data-testid={`row-preview-${row.chatId}`}>
            {preview}
          </span>
        ) : null}
        {matchLine ?? null}
        {back?.line ? (
          <span
            className={`snooze-back-line is-${back.line.tone}`}
            data-testid={`snooze-back-line-${row.chatId}`}
          >
            {back.line.text}
          </span>
        ) : null}
        {hostLabel && !special ? (
          <span className="preview" data-testid={`row-host-${row.chatId}`}>
            {hostLabel}
          </span>
        ) : null}
        {/* Deleted rows show a Restore action; every other non-special row shows
          the relative time that swaps to an archive button on hover
          (spec/14 ## Chat lifecycle → Manual archive). */}
        {snoozed ? (
          <span className="row-when" data-testid={`row-when-${row.chatId}`}>
            <span className="when-time mono" data-testid={`snooze-when-${row.chatId}`}>
              {row.snoozedUntil === null
                ? ''
                : `${isSnoozeUntilComplete(row.snoozedUntil) ? 'until ' : ''}${formatWakeTime(row.snoozedUntil, row.goal !== null)}`}
            </span>
            <button
              type="button"
              className="restore-btn"
              data-testid={`unsnooze-btn-${row.chatId}`}
              onClick={handleUnsnooze}
              title="Unsnooze"
              aria-label="Unsnooze chat"
            >
              <Clock size={14} aria-hidden />
            </button>
          </span>
        ) : hidden ? (
          <span className="row-when" data-testid={`row-when-${row.chatId}`}>
            <span className="when-time mono">{formatWhen(row.lastUpdated)}</span>
            <button
              type="button"
              className="restore-btn"
              data-testid={`show-btn-${row.chatId}`}
              onClick={handleShow}
              title="Unhide"
              aria-label="Unhide chat"
            >
              <Eye size={14} aria-hidden />
            </button>
          </span>
        ) : deleted ? (
          <span className="row-when" data-testid={`row-when-${row.chatId}`}>
            <span className="when-time mono">{formatWhen(row.lastUpdated)}</span>
            <button
              type="button"
              className="restore-btn"
              data-testid={`restore-btn-${row.chatId}`}
              onClick={handleRestore}
              title="Restore"
              aria-label="Restore chat"
            >
              <RotateCcw size={14} aria-hidden />
            </button>
          </span>
        ) : !special ? (
          <span className="row-when" data-testid={`row-when-${row.chatId}`}>
            {/* spec/14 § Sidebar §3 — a pinned row marks its state at rest
              with a small grey pin beside the time, in the slot the pin BUTTON
              takes over on hover, so the state is read in the same place it
              is changed. Beside the time rather than the title: the title
              line carries at most one mark (the goal marker), and a pin
              stacked in front of it next to the status badge was the third
              glyph in a line on a pinned goal row. */}
            {row.pinned ? (
              <Pin
                className="when-pin"
                data-testid={`row-pin-${row.chatId}`}
                size={11}
                aria-label="pinned"
              />
            ) : null}
            <span className="when-time mono">
              {archived ? formatArchivedAt(row.lastUpdated) : formatWhen(row.lastUpdated)}
            </span>
          </span>
        ) : null}
        {deleted || snoozed || hidden ? null : (
          <span className="row-tools">
            {/* Archive (spec/14 ## Chat lifecycle → Manual archive). Grouped with
            the other row actions top-right; special threads can't be archived. */}
            {special ? null : (
              <button
                type="button"
                className="pin-btn archive-btn"
                data-testid={`archive-btn-${row.chatId}`}
                onClick={handleArchive}
                title={archived ? 'Unarchive' : 'Archive'}
                aria-label={archived ? 'Unarchive chat' : 'Archive chat'}
              >
                {archived ? (
                  <PackageOpen size={14} aria-hidden />
                ) : (
                  <Archive size={14} aria-hidden />
                )}
              </button>
            )}
            {/* E4: pin/unpin toggle. Special threads have fixed slots and can't be
            pinned (spec/04 § Pinning), so the control is hidden for them. */}
            {special ? null : (
              <button
                type="button"
                className={`pin-btn ${row.pinned ? 'is-pinned' : ''}`}
                data-testid={`pin-btn-${row.chatId}`}
                onClick={handlePin}
                title={row.pinned ? 'Unpin' : 'Pin'}
                aria-label={row.pinned ? 'Unpin chat' : 'Pin chat'}
                aria-pressed={row.pinned}
              >
                <Pin size={14} aria-hidden />
              </button>
            )}
            {/* spec/06 ## Voice-note shortcuts on every chat row: press-and-hold
            the mic to open the voice-note overlay targeted at THIS row's chat
            (without opening it); release sends. A bare click must not navigate
            into the chat. */}
            <button
              type="button"
              // On the Manager row this sits in a trio with Call and Hands-free
              // (spec/14 § Manager) — same accent-tinted, always-visible size as
              // those two, rather than the small grey hover-tool ordinary rows use.
              className={`mic-btn${special ? ' mic-btn--manager-ctl' : ''}`}
              title="Voice note"
              aria-label="voice note"
              data-testid={`row-mic-${row.chatId}`}
              onMouseDown={(e) => {
                // Left button only: a right-click on the mic is a request for the
                // row's context menu, and starting a recording from it would be a
                // hidden side effect of opening a menu.
                if (e.button !== 0) return;
                e.preventDefault();
                e.stopPropagation();
                const note = useVoiceStore.getState().note;
                // Second tap while already in a sustained toggle session → send.
                if (note && note.chatId === row.chatId && note.gesture === 'toggle') {
                  sendVoiceNote();
                  pressAt.current = null;
                  return;
                }
                pressAt.current = Date.now();
                void startVoiceNote(row.chatId, 'ptt');
              }}
              onMouseUp={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const started = pressAt.current;
                pressAt.current = null;
                if (started === null) return; // release of the send-tap above
                const note = useVoiceStore.getState().note;
                if (!note || note.gesture !== 'ptt') return;
                if (Date.now() - started < TAP_MS) {
                  // Tap, not hold → enter persistent Superwhisper-style toggle mode.
                  promoteNoteToToggle();
                } else {
                  sendVoiceNote();
                }
              }}
              onMouseLeave={() => {
                // Pointer left while holding: commit the PTT note (it was a hold,
                // not a tap). A toggle session is unaffected — it persists.
                const started = pressAt.current;
                if (started === null) return;
                pressAt.current = null;
                const note = useVoiceStore.getState().note;
                if (note && note.gesture === 'ptt' && Date.now() - started >= TAP_MS) {
                  sendVoiceNote();
                } else if (note && note.gesture === 'ptt') {
                  // Left before the tap threshold elapsed — treat as a tap.
                  promoteNoteToToggle();
                }
              }}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
            >
              <Mic size={14} aria-hidden />
            </button>
            {/* Call — a live voice call with the Manager (spec/07 § Session modes,
              mode 'call'). Same control, icon and behaviour as the composer's own
              Call button (Composer.tsx `call-btn`, spec/14 § Composer): it opens
              the session; ending it is the open session's own control (VoiceBar),
              not a toggle here. Manager-only — ordinary rows reach calls by
              opening the chat. */}
            {special ? (
              <button
                type="button"
                className="mic-btn mic-btn--manager-ctl"
                title="Call"
                aria-label="call"
                data-testid="row-call"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  void startCall(row.chatId);
                }}
              >
                <Phone size={14} aria-hidden />
              </button>
            ) : null}
            {/* Hands-free — the same sustained session as Call, opened in
              continuous mode (spec/07 § Session modes, mode 'hands-free'). It sits
              open for hours while the user is plastering a wall or driving, and
              only speaks when the Manager decides something is worth the
              interruption. Clicking it while one is open ends it, so a single
              control both starts and stops. */}
            {special ? (
              <button
                type="button"
                className={`mic-btn mic-btn--manager-ctl${handsFreeOpen ? ' active' : ''}`}
                title={handsFreeOpen ? 'End hands-free session' : 'Hands-free'}
                aria-label={handsFreeOpen ? 'end hands-free session' : 'start hands-free session'}
                data-testid="row-handsfree"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (handsFreeOpen) {
                    endVoiceCall();
                    return;
                  }
                  void startVoiceCall(row.chatId, 'hands-free');
                }}
              >
                <Ear size={14} aria-hidden />
              </button>
            ) : null}
          </span>
        )}
      </Link>
      {/* spec/14 § Row context menu. Portalled to the body, so it is drawn
          outside the row's clipped, scrolling ancestors — and rendered as the
          row's SIBLING, not its child: a portal still bubbles its events
          through the REACT tree, so a menu item inside the <Link> would reach
          the row's own click handler and navigate into the chat. Special
          threads get no menu at all — none of its actions applies to them, so
          the browser keeps its own. */}
      {special ? null : (
        <ContextMenu
          anchor={menu.anchor}
          items={menu.anchor === null ? [] : contextItems()}
          onClose={menu.close}
          label="Chat actions"
          testId={`chat-context-menu-${row.chatId}`}
        />
      )}
    </>
  );
});

/** Compact relative time for sidebar rows (e.g. `2m`, `3h`, `5d`). */
// An archived row's `lastUpdated` is frozen at archive time, so a bare "3d"
// would read as the chat's age. Say what it is, with the absolute time.
function formatArchivedAt(ms: number): string {
  if (!ms) return '';
  return `Archived ${formatDateTime(ms)}`;
}

function formatWhen(ms: number): string {
  if (!ms) return '';
  const delta = Date.now() - ms;
  if (delta < 60_000) return 'now';
  const mins = Math.floor(delta / 60_000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/**
 * Folder-group header label. Full POSIX paths overflow and ellipsis truncates
 * the END — hiding the project name (the part that matters). Show the last two
 * segments with a leading ellipsis so the meaningful tail stays visible; the
 * full path is on the `title` tooltip.
 */
/**
 * The project's name in a folder header: its basename, plus the host's name in
 * brackets when a project on another host shares that basename (spec/04 § Name
 * — the same rule a chat title follows). A name used on one host carries no host.
 */
function projectLabel(
  folder: string,
  hostId: string,
  groups: Array<{ folder: string; hostId: string }>,
  hostNames: Record<string, string>,
): string {
  const base = folderBasename(folder);
  const ambiguous = groups.some((g) => g.hostId !== hostId && folderBasename(g.folder) === base);
  return ambiguous ? `${base} (${(hostNames[hostId] ?? hostId).trim()})` : base;
}

/** Last path segment (the folder's basename) — the folder-head + Recent label. */
function folderBasename(folder: string): string {
  const segs = folder.split('/').filter(Boolean);
  return segs.length > 0 ? segs[segs.length - 1]! : folder;
}

/**
 * Archive a WHOLE project — every chat in the folder — at once (spec/14 §
 * Folders). Each archive is the same reversible per-chat soft-archive (restore
 * individually from Archived); once all are archived the folder drops out of the
 * active list. Confirmed first since it moves many chats. NO FALLBACK: a failed
 * archive reverts that chat and surfaces the error.
 */
/**
 * The bulk-action bar for a shift-click selection (spec/14 § Sidebar →
 * Selecting multiple rows). `N selected` plus archive / delete / clear — icons
 * with tooltips, no explainer copy (§ Copy — no helper text). It renders only
 * while a selection exists, and Esc clears it.
 */
function SelectionBar(): JSX.Element | null {
  const selected = useSelectionStore((s) => s.selected);
  const navigate = useNavigate();

  useEffect(() => {
    if (selected.length === 0) return;
    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') useSelectionStore.getState().clear();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected.length]);

  if (selected.length === 0) return null;

  return (
    <div className="sb-selection" data-testid="selection-bar">
      <span className="sel-count" data-testid="selection-count">
        {selected.length} selected
      </span>
      <button
        type="button"
        className="pin-btn"
        data-testid="selection-archive"
        onClick={() => archiveSelected(selected, navigate)}
        title="Archive selected"
        aria-label={`archive ${selected.length} selected chats`}
      >
        <Archive size={14} aria-hidden />
      </button>
      <button
        type="button"
        className="pin-btn danger"
        data-testid="selection-delete"
        onClick={() => deleteSelected(selected)}
        title="Delete selected"
        aria-label={`delete ${selected.length} selected chats`}
      >
        <DeleteIcon size={14} aria-hidden />
      </button>
      <button
        type="button"
        className="pin-btn"
        data-testid="selection-clear"
        onClick={() => useSelectionStore.getState().clear()}
        title="Clear selection"
        aria-label="Clear selection"
      >
        <CloseIcon size={14} aria-hidden />
      </button>
    </div>
  );
}

/**
 * The right-click menu over a multi-selection (spec/14 § Row context menu): the
 * actions that make sense across several chats, each the single-row action
 * applied to every selected chat. Pin/Unpin follows the first selected chat.
 */
function bulkContextItems(chatIds: string[], navigate: (to: string) => void): ContextMenuItem[] {
  const chats = useChatStore.getState().chats;
  const pinTo = !(chats[chatIds[0]!]?.pinned ?? false);
  const each = (fn: (chatId: string) => void) => () => {
    for (const chatId of chatIds) fn(chatId);
    useSelectionStore.getState().clear();
  };
  return [
    {
      id: 'mark-unread',
      label: 'Mark as unread',
      icon: <MailOpen size={14} aria-hidden />,
      run: each((chatId) => useChatStore.getState().markUnread(chatId)),
    },
    {
      id: 'pin',
      label: pinTo ? 'Pin' : 'Unpin',
      icon: <Pin size={14} aria-hidden />,
      run: each((chatId) => {
        useChatStore.getState().setPinned(chatId, pinTo);
        void api.pinChat(chatId, pinTo).catch((err) => {
          useChatStore.getState().setPinned(chatId, !pinTo);
          useUiStore.getState().pushError(failed('pin'), undefined, (err as Error).message);
        });
      }),
    },
    {
      id: 'snooze',
      label: 'Snooze',
      icon: <Clock size={14} aria-hidden />,
      run: () => useUiStore.getState().openSnoozeSheet({ kind: 'chats', chatIds }),
    },
    {
      id: 'hide',
      label: 'Hide',
      icon: <EyeOff size={14} aria-hidden />,
      run: each((chatId) => {
        useChatStore.getState().setHidden(chatId, true);
        void api.hideChat(chatId, true).catch((err) => {
          useChatStore.getState().setHidden(chatId, false);
          useUiStore.getState().pushError(failed('hide'), undefined, (err as Error).message);
        });
      }),
    },
    {
      id: 'archive',
      label: 'Archive',
      icon: <Archive size={14} aria-hidden />,
      run: () => archiveSelected(chatIds, navigate),
    },
    {
      id: 'delete',
      label: 'Delete',
      icon: <DeleteIcon size={14} />,
      danger: true,
      run: () => deleteSelected(chatIds),
    },
  ];
}

/**
 * Archive every selected chat, after ONE confirm naming the count (the app's
 * own modal, never `window.confirm`) — the same ask the folder header's
 * archive buttons make, since this too moves many chats on a single click.
 * On confirm it is the row's own archive action applied across the selection:
 * optimistic flip + REST, each row reverting on its own failure (NO FALLBACK —
 * a failure is toasted, never swallowed).
 */
function archiveSelected(chatIds: string[], navigate: (to: string) => void): void {
  if (chatIds.length === 0) return;
  const ui = useUiStore.getState();
  void ui
    .confirm({
      title: 'Archive chats',
      message: `Archive ${chatIds.length} selected chat${chatIds.length === 1 ? '' : 's'}? They move to Archived (restore any of them individually).`,
      confirmLabel: 'Archive',
    })
    .then((ok) => {
      if (!ok) return;
      const store = useChatStore.getState();
      navigateAfterArchive(navigate, chatIds);
      for (const chatId of chatIds) {
        store.setArchived(chatId, true);
        void api.archiveChat(chatId, true).catch((err) => {
          useChatStore.getState().setArchived(chatId, false);
          ui.pushError(failed('archive'), undefined, (err as Error).message);
        });
      }
      useSelectionStore.getState().clear();
    });
}

/**
 * Soft-delete every selected chat, after ONE confirm naming the count (the
 * app's own modal, never `window.confirm`). Recoverable from the Deleted
 * section, exactly like a single-chat delete.
 */
function deleteSelected(chatIds: string[]): void {
  if (chatIds.length === 0) return;
  const ui = useUiStore.getState();
  void ui
    .confirm({
      title: 'Delete chats',
      message: `Delete ${chatIds.length} selected chat${chatIds.length === 1 ? '' : 's'}? They move to Deleted and can be restored.`,
      confirmLabel: 'Delete',
      danger: true,
    })
    .then((ok) => {
      if (!ok) return;
      for (const chatId of chatIds) {
        useChatStore.getState().setDeleted(chatId, true);
        void api
          .deleteChat(chatId)
          // Deleted for real — its unsent composer text goes with it (spec/14
          // § Composer). A failed delete keeps what was typed.
          .then(() => clearComposerDraft(chatId))
          .catch((err) => {
            useChatStore.getState().setDeleted(chatId, false);
            ui.pushError(failed('delete'), undefined, (err as Error).message);
          });
      }
      useSelectionStore.getState().clear();
    });
}

function archiveProject(name: string, rows: ChatRow[], navigate: (to: string) => void): void {
  if (rows.length === 0) return;
  const ui = useUiStore.getState();
  void ui
    .confirm({
      title: 'Archive project',
      message: `Archive the "${name}" project? Its ${rows.length} chat${rows.length === 1 ? '' : 's'} move to Archived (restore any of them individually).`,
      confirmLabel: 'Archive',
    })
    .then((ok) => {
      if (!ok) return;
      const store = useChatStore.getState();
      navigateAfterArchive(
        navigate,
        rows.map((c) => c.chatId),
      );
      for (const c of rows) {
        store.setArchived(c.chatId, true);
        void api.archiveChat(c.chatId, true).catch((err) => {
          store.setArchived(c.chatId, false);
          ui.pushError(failed('archive'), undefined, (err as Error).message);
        });
      }
    });
}

/**
 * "Archive all in project" — the wider of the folder header's two archive
 * buttons (spec/14 § Sidebar → Folders). `archiveProject` above moves only the
 * rows DRAWN under the header; this moves every chat in the folder, including
 * the pinned and snoozed ones that live in their own sections.
 */
function archiveAllInProject(
  name: string,
  folder: string,
  hostId: string,
  navigate: (to: string) => void,
): void {
  const rows = chatsInProject(Object.values(useChatStore.getState().chats), folder, hostId);
  if (rows.length === 0) return;
  const ui = useUiStore.getState();
  void ui
    .confirm({
      title: 'Archive all in project',
      message: `Archive ALL ${rows.length} chat${rows.length === 1 ? '' : 's'} in "${name}", including any pinned and snoozed ones? They move to Archived (restore any of them individually).`,
      confirmLabel: 'Archive all',
    })
    .then((ok) => {
      if (!ok) return;
      const store = useChatStore.getState();
      navigateAfterArchive(
        navigate,
        rows.map((c) => c.chatId),
      );
      for (const c of rows) {
        store.setArchived(c.chatId, true);
        void api.archiveChat(c.chatId, true).catch((err) => {
          store.setArchived(c.chatId, false);
          ui.pushError(failed('archive'), undefined, (err as Error).message);
        });
      }
    });
}
