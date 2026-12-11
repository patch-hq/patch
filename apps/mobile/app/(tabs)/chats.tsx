// Chats tab — a slim header (wordmark + connection dot, search button), then a
// full-width column: Manager at top, then user-pinned, then folders, then
// Hidden, Snoozed and Archived (all collapsed by
// default, each header carrying a count). Search asks the server (spec/03 § Chat
// search) once the query is long enough to send, and filters the loaded rows
// locally until it answers. Mirrors the web sidebar shape (spec/15 ## Chats tab).

import React from 'react';
import { FlatList, Pressable, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import {
  AlarmClock,
  Archive,
  Bell,
  Bot,
  Ear,
  FileText,
  Inbox,
  MessageCircle,
  Phone,
  Search,
  X,
} from 'lucide-react-native';
import { showNotificationsDrawer } from '../../src/components/NotificationsDrawer';
import { useNotificationsStore } from '../../src/stores/notificationsStore';
import { showSnoozeSheet } from '../../src/components/SnoozeSheet';
import { ProjectSnoozedRow } from '../../src/components/ProjectSnoozedRow';
import type { ChatSearchHit, ChatSearchHostResult } from '@patch/wire';
import { useChatRow, useChatStore, useRosterRows } from '../../src/stores/chatStore';
import { roster, useRosterVersion } from '../../src/stores/rosterIndex';
import { ChatRowItem, useSettledPreview } from '../../src/components/ChatRow';
import { BatchView } from '../../src/components/BatchView';
import { OfflineBanner } from '../../src/components/OfflineBanner';
import { AppUpdateBanner } from '../../src/components/AppUpdateBanner';
import { HostUpdateStuckBanner } from '../../src/components/HostUpdateStuckBanner';
import { EmptyState } from '../../src/components/EmptyState';
import { EMPTY_STATES } from '../../src/lib/emptyStates';
import { needsAttention, sortAttentionQueue } from '../../src/lib/attentionQueue';
import { matchesStateFilter, type ChatStateFilter } from '../../src/lib/stateFilter';
import { useBatchStore, useBatchView } from '../../src/stores/batchStore';
import { useExperimental } from '../../src/stores/settingsStore';
import { useUiStore } from '../../src/stores/uiStore';
import { SidebarViewRow, useEffectiveGrouping } from '../../src/components/ViewRow';
import { useTasksStore, newTaskId } from '../../src/stores/tasksStore';
import { buildTaskEntries, type TaskListEntry } from '../../src/lib/tasksGrouping';
import {
  AddTaskField,
  AreaHeader,
  NewAreaLine,
  TaskChatBox,
  TaskEmptyLine,
  TaskLine,
  TasksNote,
  UnsortedHeader,
} from '../../src/components/TasksList';
import { applySidebarView } from '../../src/lib/sidebarView';
import {
  CHATS_SEARCHING,
  CHATS_SEARCH_MORE,
  CHATS_SEARCH_PLACEHOLDER,
  chatSearchFailed,
} from '../../src/lib/labels';
import { filterChats } from '../../src/lib/chatFilter';
import { groupByStatus, type SidebarGrouping } from '../../src/lib/statusGroups';
import {
  hostMarkerText,
  localSearchHits,
  searchableQuery,
  useChatSearch,
  type ChatSearchState,
  searchHitRoute,
} from '../../src/lib/chatSearch';
import { ChatSearchHitRow, SearchMatchLine } from '../../src/components/ChatSearchHitRow';
import { connectionDotColor, hostsDown, hostsDownSummary } from '../../src/lib/connection';
import { usePresenceStore } from '../../src/stores/presenceStore';
import { fonts, radii, space, textMin, typography, useTheme } from '../../src/lib/theme';
import { startVoiceNote, releaseVoiceNoteIfHeld } from '../../src/lib/voiceNote';
import { startCall, startVoiceCall } from '../../src/lib/voiceCall';
import type { ChatRow, DisplayBadge } from '../../src/stores/types';
import { useChatBadge } from '../../src/lib/chatBadge';
import { isRunning } from '../../src/stores/types';
import { badgeColor } from '../../src/lib/badge';
import { getSectionOpen, setSectionOpen } from '../../src/lib/sectionCollapse';
import type { CollapsibleSection } from '../../src/lib/sectionCollapse';
import { hasDraftText, useNewChatDraftStore } from '../../src/stores/newChatDraftStore';

/** This tab's own four collapsible sections — a narrower slice of the
 * shared `CollapsibleSection` key space (spec/15 §§ Chats tab, Jobs screen
 * store their fold state under the same MMKV-backed helper but each only
 * ever toggles its own sections). */
type ChatsTabSection = Extract<CollapsibleSection, 'hidden' | 'snoozed' | 'archived'>;
import { useSectionCounts, type SectionCounts } from '../../src/lib/sectionCounts';
import { useArchivedChats, useHiddenChats } from '../../src/lib/archivedChats';

// Manager card — the fixed slot at the top of the list, drawn as its own card
// rather than a chat row (spec/15 ## Chats tab §1): an avatar, the name, the
// last message, the Manager's status, and Call / Hands-free buttons that start
// the same sessions the Manager chat's top bar does. Tap opens the Manager
// thread; tap-and-hold sends a voice note to it (the Voice tab's gesture). It
// does NOT reuse ChatRowItem, whose status badge and Pin/Delete sheet are both
// wrong for the fixed Manager slot.
const MANAGER_STATUS: Record<DisplayBadge, string> = {
  working: 'Working',
  permission: 'Waiting on you',
  errored: 'Failed',
  signin: 'Needs sign-in',
  paused: 'Paused',
  away: 'Host away',
  done: 'New reply',
  agents: 'Agents running',
  background: 'Background job',
  monitoring: 'Monitoring',
  read: 'Idle',
};

function ManagerRow({ chatId }: { chatId: string }): React.ReactElement | null {
  const row = useChatRow(chatId);
  return row === undefined ? null : <ManagerCard row={row} />;
}

function ManagerCard({ row }: { row: ChatRow }): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const preview = useSettledPreview(row);
  const badge = useChatBadge(row);
  const statusColor = badgeColor(badge, colors);
  const actionButton = {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: space.sm,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.accentSoft,
    backgroundColor: colors.paperRaised,
  } as const;
  const actionLabel = {
    ...typography.label,
    marginLeft: space.xs,
    color: colors.ink,
  } as const;
  return (
    <Pressable
      testID="manager-card"
      onPress={() => router.push(`/chats/${row.chatId}`)}
      onLongPress={() => startVoiceNote(row.chatId, 'hold')}
      onPressOut={() => releaseVoiceNoteIfHeld(row.chatId)}
      delayLongPress={350}
      accessibilityRole="button"
      accessibilityLabel="Open chat manager"
      style={{
        marginHorizontal: space.lg,
        marginBottom: space.md,
        padding: space.md,
        backgroundColor: colors.accentTint,
        borderColor: colors.accentSoft,
        borderWidth: 1,
        borderRadius: radii.lg,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <View
          testID="manager-avatar"
          style={{
            width: 44,
            height: 44,
            borderRadius: 22,
            backgroundColor: colors.paperRaised,
            borderWidth: 1,
            borderColor: colors.accentSoft,
            alignItems: 'center',
            justifyContent: 'center',
            marginRight: space.md,
          }}
        >
          <Bot size={24} color={colors.leafSoft} />
        </View>
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline' }}>
            <Text
              numberOfLines={1}
              style={{ ...typography.rowTitle, flex: 1, fontSize: 17, color: colors.ink }}
            >
              {row.name ?? 'Manager'}
            </Text>
            <Text
              testID="manager-status"
              numberOfLines={1}
              style={{
                ...typography.meta,
                flexShrink: 0,
                marginLeft: space.sm,
                color: statusColor,
              }}
            >
              {MANAGER_STATUS[badge]}
            </Text>
          </View>
          <Text
            numberOfLines={2}
            style={{ ...typography.secondary, color: colors.ink2, marginTop: 2 }}
          >
            {preview}
          </Text>
        </View>
      </View>
      <View style={{ flexDirection: 'row', marginTop: space.md, gap: space.sm }}>
        <Pressable
          onPress={() => void startCall(row.chatId)}
          accessibilityRole="button"
          accessibilityLabel="Call Manager"
          style={actionButton}
        >
          <Phone size={16} color={colors.ink} />
          <Text style={actionLabel}>Call</Text>
        </Pressable>
        <Pressable
          onPress={() => startVoiceCall(row.chatId, 'hands-free')}
          accessibilityRole="button"
          accessibilityLabel="Hands-free with Manager"
          style={actionButton}
        >
          <Ear size={16} color={colors.ink} />
          <Text style={actionLabel}>Hands-free</Text>
        </Pressable>
      </View>
    </Pressable>
  );
}

// Snoozed section body (spec/15 ## Chats tab §6; spec/04 § Snooze). Rendered as
// ONE list item holding every snoozed row, because a snoozed chat is defined by
// where it is drawn: this is the one place it appears, and grouping the rows
// makes that containment structural rather than a convention rows have to obey.
// Each row is a plain ChatRowItem — it shows its wake time in the timestamp
// slot, and Unsnooze is on its swipe tray and long-press sheet.
function SnoozedSection({ chatIds }: { chatIds: readonly string[] }): React.ReactElement {
  return (
    <View testID="snoozed-section">
      {chatIds.length === 0 ? (
        <EmptyState
          icon={AlarmClock}
          title={EMPTY_STATES.snoozed.title}
          body={EMPTY_STATES.snoozed.body}
        />
      ) : (
        chatIds.map((id) => <ChatRowItem key={id} chatId={id} />)
      )}
    </View>
  );
}

function folderName(folder: string): string {
  return folder.split('/').filter(Boolean).pop() ?? folder;
}

// The Chats tab's slim header (spec/15 ## Chats tab § Header): the wordmark with
// its connection dot on the left, the search button on the right; searching
// swaps the row's content for the search field and a close button. Fixed at
// HEADER_HEIGHT either way, so opening search never shifts the list. It is the
// list's top gap as well — the first row sits straight under it.
const HEADER_HEIGHT = 44;

function ChatsHeader({
  searching,
  query,
  onQuery,
  onOpenSearch,
  onCloseSearch,
  onShowArchived,
}: {
  searching: boolean;
  query: string;
  onQuery: (q: string) => void;
  onOpenSearch: () => void;
  onCloseSearch: () => void;
  onShowArchived: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  // The dot reflects the WS link ONLY (spec/15 § Offline / error states); the
  // host being down is its own app-level banner, never this dot.
  const conn = usePresenceStore((s) => s.connection);
  const unread = useNotificationsStore((s) => s.unread);
  const hosts = usePresenceStore((s) => s.hosts);
  const hostDown = conn === 'connected' && hostsDown(hosts).length > 0;
  const dotColor = connectionDotColor(conn, colors, hostDown);
  // spec/14 § New chat drafts, spec/15 § New chat flow — the full Drafts list,
  // same as desktop's sidebar section. A draft only counts here while it has
  // text (`hasDraftText`), same rule as the sidebar's own list.
  const draftCount = useNewChatDraftStore(
    (s) => Object.values(s.drafts).filter((d) => hasDraftText(d.text)).length,
  );
  const iconButton = {
    width: HEADER_HEIGHT,
    height: HEADER_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
    // Pull the 44dp touch target's padding out past the row's edge, so the
    // glyph itself lines up with the rows' right-hand content.
    marginRight: -space.md,
  } as const;
  return (
    <View
      testID="chats-header"
      style={{
        height: HEADER_HEIGHT,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: space.lg,
      }}
    >
      {searching ? (
        <>
          <TextInput
            autoFocus
            value={query}
            onChangeText={onQuery}
            returnKeyType="search"
            placeholder={CHATS_SEARCH_PLACEHOLDER}
            placeholderTextColor={colors.ink3}
            accessibilityLabel="chats-search"
            style={{
              flex: 1,
              color: colors.ink,
              fontFamily: fonts.body,
              fontSize: 15,
              paddingVertical: 0,
            }}
          />
          <Pressable
            onPress={onCloseSearch}
            accessibilityRole="button"
            accessibilityLabel="Close search"
            style={iconButton}
          >
            <X size={20} color={colors.ink2} />
          </Pressable>
        </>
      ) : (
        <>
          <Text style={{ ...typography.wordmark, color: colors.leafSoft }}>patch</Text>
          {/* Rides the wordmark's ascender, as on web (spec/14 § Sidebar §1).
              No dot at all before the first connect lands. */}
          {dotColor === null ? null : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                hostDown ? `hosts down:\n${hostsDownSummary(hosts)}` : 'connection state'
              }
              testID={hostDown ? 'connection-dot-host-down' : `connection-dot-${conn}`}
              onPress={() => router.push('/settings/hosts' as Href)}
              hitSlop={12}
              style={{
                width: 8,
                height: 8,
                borderRadius: 4,
                backgroundColor: dotColor,
                marginLeft: space.xs,
                marginBottom: space.md,
              }}
            />
          )}
          <View style={{ flex: 1 }} />
          {draftCount > 0 ? (
            <Pressable
              testID="chats-drafts-button"
              onPress={() => router.push('/drafts')}
              accessibilityRole="button"
              accessibilityLabel={`Drafts (${draftCount})`}
              style={{ ...iconButton, flexDirection: 'row' }}
            >
              <FileText size={20} color={colors.ink2} />
              <View
                testID="chats-drafts-badge"
                style={{
                  position: 'absolute',
                  top: 2,
                  right: 2,
                  minWidth: 18,
                  height: 18,
                  borderRadius: 9,
                  paddingHorizontal: 3,
                  backgroundColor: colors.leaf,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text
                  style={{ color: colors.paper, fontSize: textMin, fontFamily: fonts.bodyBold }}
                >
                  {draftCount}
                </Text>
              </View>
            </Pressable>
          ) : null}
          <Pressable
            testID="chats-archived-button"
            onPress={onShowArchived}
            accessibilityRole="button"
            accessibilityLabel="Archived chats"
            style={iconButton}
          >
            <Archive size={20} color={colors.ink2} />
          </Pressable>
          <Pressable
            onPress={showNotificationsDrawer}
            accessibilityRole="button"
            accessibilityLabel={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
            style={iconButton}
          >
            <Bell size={20} color={unread > 0 ? colors.ink : colors.ink2} />
          </Pressable>
          <Pressable
            onPress={onOpenSearch}
            accessibilityRole="button"
            accessibilityLabel="Search chats"
            style={iconButton}
          >
            <Search size={20} color={colors.ink2} />
          </Pressable>
        </>
      )}
    </View>
  );
}

/** A list entry that is not a chat row; a chat row is its chat id. */
type Marker =
  | {
      kind: 'header';
      label: string;
      /** A project's header: the folder path, so its clock can snooze the project. */
      folder?: string;
      /** The collapsible section this header opens and closes; absent = a plain label. */
      toggle?: ChatsTabSection;
      /** A collapsible header's count; `null` draws none (not loaded yet). */
      count?: number | null;
    }
  | { kind: 'manager'; chatId: string }
  | { kind: 'tasks'; entry: TaskListEntry }
  | { kind: 'snoozed-section'; chatIds: readonly string[] }
  | { kind: 'project-snoozed'; folder: string; count: string; back: string }
  | { kind: 'attention-empty' }
  | { kind: 'chats-empty' }
  | { kind: 'search-empty' };
type ListItem = string | Marker;

/** What the Tasks grouping reads besides the rows (spec/15 § Tasks grouping). */
type TasksInput = Omit<Parameters<typeof buildTaskEntries>[0], 'chatIds' | 'narrowed'>;

const taskMarkers = (entries: TaskListEntry[]): ListItem[] =>
  entries.map((entry): ListItem => ({ kind: 'tasks', entry }));

interface Open {
  hidden: boolean;
  snoozed: boolean;
  archived: boolean;
}

/**
 * The list, top to bottom (spec/15 ## Chats tab). With a search query every
 * section is filtered by it — pinned, folders, hidden, snoozed and archived
 * alike, Manager included — collapsed sections are searched too, sections with
 * no match drop out entirely, and the collapse toggles and counts step aside
 * (they describe the whole section, not the matches).
 *
 * `attentionMatches`, when non-null (the view dropdown's Unread option, and
 * not currently searching), replaces the whole list with just Manager + a
 * Pinned/Folders view filtered down to it and re-ordered FIFO
 * (`sortAttentionQueue`) — Hidden, Snoozed and Archived hide
 * entirely, same as the web sidebar's mode (`14-design-web.md` § Chat
 * lifecycle → Needs attention toggle).
 *
 * `stateFilter` (the dropdown's Working/Waiting on you/Failed options) narrows
 * Pinned + Folders the same way `attentionMatches` does, but leaves
 * Hidden, Snoozed and Archived showing — it answers "what's failed", not "what
 * needs me", so the rest of the list stays reachable (mirrors web's own
 * `matchesStateFilter`, which only ever touches pinned/folder rows).
 */
function buildSections(
  chats: Record<string, ChatRow>,
  open: Open,
  counts: SectionCounts,
  query: string,
  attentionMatches: ((row: ChatRow) => boolean) | null,
  stateFilter: ChatStateFilter,
  grouping: SidebarGrouping = 'project',
  managerOn = false,
  tasksInput: TasksInput | null = null,
): ListItem[] {
  const searching = query.trim() !== '';
  const rowsOf = (ids: readonly string[]): ChatRow[] => ids.map((id) => chats[id]!);
  const idsOf = (rows: readonly ChatRow[]): string[] => rows.map((r) => r.chatId);
  const match = (ids: readonly string[]): readonly string[] =>
    searching ? idsOf(filterChats(rowsOf(ids), query)) : ids;
  // Only Pinned + Folders answer the state filter (see doc comment above) —
  // Manager, Hidden, Snoozed and Archived are untouched by it.
  const matchPinnedOrFolder = (ids: readonly string[]): readonly string[] => {
    const byQuery = match(ids);
    return stateFilter === 'all'
      ? byQuery
      : byQuery.filter((id) => matchesStateFilter(chats[id]!, stateFilter));
  };

  // Which section a chat is in and in what order is the roster index's (a
  // hidden chat is drawn in Hidden and nowhere else, a snoozed one wherever
  // the clock says); this only lays the sections out.
  const managerId = roster.manager();
  const hidden = roster.hidden();
  const snoozed = roster.snoozed();
  const userArchived = roster.archived();
  const pinned = roster.pinned();
  const folders = roster.folders();

  const out: ListItem[] = [];
  const rows = (ids: readonly string[]): void => {
    for (const id of ids) out.push(id);
  };
  // No section header over Manager: the row is itself named "Manager".
  if (managerOn && managerId !== null && match([managerId]).length > 0)
    out.push({ kind: 'manager', chatId: managerId });

  if (attentionMatches && !searching) {
    const attention = (ids: readonly string[]): string[] =>
      idsOf(sortAttentionQueue(rowsOf(ids).filter(attentionMatches)));
    let anyRows = false;
    const pinnedAttention = attention(pinned);
    if (pinnedAttention.length > 0) {
      anyRows = true;
      out.push({ kind: 'header', label: 'Pinned' });
      rows(pinnedAttention);
    }
    if (grouping === 'tasks' && tasksInput) {
      const flat = folders.flatMap(([, ids]) => attention(ids));
      if (flat.length > 0) anyRows = true;
      out.push(...taskMarkers(buildTaskEntries({ ...tasksInput, chatIds: flat, narrowed: true })));
    } else {
      for (const [folder, ids] of folders) {
        const shown = attention(ids);
        if (shown.length === 0) continue;
        anyRows = true;
        out.push({ kind: 'header', label: folder || '(no folder)' });
        rows(shown);
      }
    }
    if (!anyRows) out.push({ kind: 'attention-empty' });
    // Archived stays reachable under the Unread filter: it is an archive, not
    // part of the "what needs me" queue, but it is never hidden.
    out.push({ kind: 'header', label: 'Archived', toggle: 'archived', count: counts.archived });
    if (open.archived) rows(userArchived);
    return out;
  }

  const pinnedShown = matchPinnedOrFolder(pinned);
  if (pinnedShown.length > 0) {
    out.push({ kind: 'header', label: 'Pinned' });
    rows(pinnedShown);
  }
  let folderRows = 0;
  // Each folder's rows are already in spec/14 § Sidebar ordering — the user's
  // own last activity, never `lastUpdated`: an agent reply, a status change, a
  // job tick or a finished turn must not move a row.
  const folderShown = folders
    .map(([folder, ids]): [string, readonly string[]] => [folder, matchPinnedOrFolder(ids)])
    .filter(([, shown]) => shown.length > 0);
  if (grouping === 'tasks' && tasksInput) {
    const flat = folderShown.flatMap(([, shown]) => shown);
    folderRows += flat.length;
    out.push(
      ...taskMarkers(
        buildTaskEntries({
          ...tasksInput,
          chatIds: flat,
          narrowed: searching || stateFilter !== 'all',
        }),
      ),
    );
  } else if (grouping === 'status') {
    // Desktop's "Group by status": the same rows, re-bucketed under a status
    // heading each (pinned stay in their own section above).
    for (const g of groupByStatus(folderShown.flatMap(([, shown]) => rowsOf(shown)))) {
      folderRows += g.rows.length;
      out.push({ kind: 'header', label: g.label });
      rows(idsOf(g.rows));
    }
  } else {
    // A project whose chats are all snoozed has no rows of its own, but still shows its row.
    const snoozedOnly =
      searching || stateFilter !== 'all'
        ? []
        : roster
            .snoozedFolders()
            .filter((f) => !folderShown.some(([folder]) => folder === f))
            .map((f): [string, readonly string[]] => [f, []]);
    for (const [folder, shown] of [...folderShown, ...snoozedOnly].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      folderRows += shown.length;
      out.push({
        kind: 'header',
        label: folder || '(no folder)',
        ...(folder ? { folder } : {}),
      });
      rows(shown);
      const line = searching || stateFilter !== 'all' ? null : roster.projectSnooze(folder);
      if (line) out.push({ kind: 'project-snoozed', folder, ...line });
    }
  }
  // The section headers below always draw, so the list is never empty and the
  // FlatList's own empty component never shows: say it here (spec/15 § Empty
  // states). Only on a KNOWN nothing — no chat anywhere, the server's Hidden and
  // Archived totals included; an unanswered count is not a zero.
  if (
    !searching &&
    pinnedShown.length === 0 &&
    folderRows === 0 &&
    stateFilter === 'all' &&
    snoozed.length === 0 &&
    userArchived.length === 0 &&
    hidden.length === 0 &&
    counts.archived === 0 &&
    counts.hidden === 0
  ) {
    out.push({ kind: 'chats-empty' });
  }
  if (searching) {
    const hiddenShown = match(hidden);
    if (hiddenShown.length > 0) {
      out.push({ kind: 'header', label: 'Hidden' });
      rows(hiddenShown);
    }
    const snoozedShown = match(snoozed);
    if (snoozedShown.length > 0) {
      out.push({ kind: 'header', label: 'Snoozed' });
      out.push({ kind: 'snoozed-section', chatIds: snoozedShown });
    }
    const archivedShown = match(userArchived);
    if (archivedShown.length > 0) {
      out.push({ kind: 'header', label: 'Archived' });
      rows(archivedShown);
    }
    // A query that matches nothing gets a proper empty state, not a blank
    // list (spec/15 § Empty states — empty chat search).
    if (out.length === 0) out.push({ kind: 'search-empty' });
    return out;
  }

  // Hidden, like Archived, is left out of the cold-start roster: its count is
  // the server's total and opening it fetches the list (useHiddenChats), which
  // `chat.state` then keeps live.
  out.push({ kind: 'header', label: 'Hidden', toggle: 'hidden', count: counts.hidden });
  if (open.hidden) rows(hidden);
  // Snoozed counts its own rows: the cold-start list includes every snoozed
  // chat (`snoozed=include`), so the local number is exactly what opens.
  out.push({ kind: 'header', label: 'Snoozed', toggle: 'snoozed', count: snoozed.length });
  if (open.snoozed) out.push({ kind: 'snoozed-section', chatIds: [...snoozed] });
  // Archived: its count is the server's total (useSectionCounts), and opening
  // it fetches the list behind it (useArchivedChats).
  out.push({ kind: 'header', label: 'Archived', toggle: 'archived', count: counts.archived });
  if (open.archived) rows(userArchived);
  return out;
}

function taskEntryKey(e: TaskListEntry): string {
  switch (e.kind) {
    case 'area':
      return `ta-${e.area.id}`;
    case 'task':
      return `tt-${e.task.id}`;
    case 'task-chat':
      return `tc-${e.chatId}`;
    case 'task-empty':
      return `te-${e.task.id}`;
    case 'add-task':
      return `tn-${e.areaId}`;
    case 'unsorted-chat':
      return `tu-${e.chatId}`;
    default:
      return `t-${e.kind}`;
  }
}

/** An Unsorted chat: the ordinary row, naming its project on the second line. */
function UnsortedRow({ chatId }: { chatId: string }): React.ReactElement | null {
  const row = useChatRow(chatId);
  return row === undefined ? null : (
    <ChatRowItem chatId={chatId} subLine={folderName(row.folder)} />
  );
}

function listItemKey(item: ListItem): string {
  return typeof item === 'string'
    ? `r-${item}`
    : item.kind === 'header'
      ? `h-${item.label}`
      : item.kind === 'manager'
        ? `r-${item.chatId}`
        : item.kind === 'project-snoozed'
          ? `ps-${item.folder}`
          : item.kind === 'tasks'
            ? taskEntryKey(item.entry)
            : item.kind;
}

/** One row of the search results list (spec/03 § Chat search). */
type SearchItem =
  | { kind: 'searching' }
  | { kind: 'hit'; hit: ChatSearchHit; local: boolean }
  | { kind: 'empty' }
  | { kind: 'error'; message: string }
  | { kind: 'more'; busy: boolean }
  | { kind: 'host'; host: ChatSearchHostResult; text: string };

/**
 * The results list for a query long enough to send. Until the server answers
 * the current query, the loaded chats filtered locally stand in under a
 * "Searching…" line; once it answers, its hits are the list — the server is
 * the truth. A failure is a row, never only a toast, and every host that was
 * not searched is named under the results, even when there are none.
 */
function buildSearchItems(
  s: ChatSearchState,
  local: ChatSearchHit[],
  hostName: (hostId: string, fromServer: string | null) => string,
): SearchItem[] {
  if (s.status === 'waiting') {
    return [
      { kind: 'searching' },
      ...local.map((hit): SearchItem => ({ kind: 'hit', hit, local: true })),
    ];
  }
  if (s.status === 'failed') return [{ kind: 'error', message: String(s.error) }];
  const out: SearchItem[] = [];
  if (s.hits.length === 0) out.push({ kind: 'empty' });
  for (const hit of s.hits) out.push({ kind: 'hit', hit, local: false });
  if (s.nextOffset !== null) out.push({ kind: 'more', busy: s.loadingMore });
  if (s.error !== null) out.push({ kind: 'error', message: s.error });
  for (const host of s.hosts) {
    const text = hostMarkerText(host, hostName(host.hostId, host.hostName));
    if (text !== null) out.push({ kind: 'host', host, text });
  }
  return out;
}

function searchItemKey(item: SearchItem): string {
  if (item.kind === 'hit') return `hit-${item.hit.chatId}`;
  if (item.kind === 'host') return `host-${item.host.hostId}`;
  return item.kind;
}

function SearchResults({ query }: { query: string }): React.ReactElement {
  const colors = useTheme();
  const search = useChatSearch(query);
  const chats = useRosterRows();
  // A host is named as the app already names it (its self-reported hostName,
  // the Hosts section's label), then by what the server said, then its id.
  const presence = usePresenceStore((s) => s.hosts);
  const hostName = (hostId: string, fromServer: string | null): string =>
    presence[hostId]?.host?.hostName ?? presence[hostId]?.registeredName ?? fromServer ?? hostId;
  const serverNames = new Map(search.hosts.map((h) => [h.hostId, h.hostName]));
  const waiting = search.status === 'waiting';
  const local = React.useMemo(
    () => (waiting ? localSearchHits(Object.values(chats), query) : []),
    [waiting, chats, query],
  );
  const items = buildSearchItems(search, local, hostName);
  const quiet = { ...typography.meta, color: colors.ink3 } as const;
  const noteRow = { paddingHorizontal: space.lg, paddingVertical: space.sm } as const;
  return (
    <FlatList
      testID="chat-search-results"
      data={items}
      keyboardShouldPersistTaps="handled"
      keyExtractor={searchItemKey}
      renderItem={({ item }) => {
        switch (item.kind) {
          case 'searching':
            return (
              <Text testID="chat-search-searching" style={{ ...quiet, ...noteRow }}>
                {CHATS_SEARCHING}
              </Text>
            );
          case 'hit': {
            // A chat the app holds is the list's own row (same swipe tray and
            // actions) with the snippet under it; any other hit is a plain card.
            const row = chats[item.hit.chatId];
            if (row !== undefined) {
              return (
                <View testID={item.local ? 'chat-search-local-hit' : 'chat-search-hit'}>
                  <ChatRowItem
                    chatId={row.chatId}
                    to={searchHitRoute(item.hit)}
                    matchLine={<SearchMatchLine hit={item.hit} />}
                  />
                </View>
              );
            }
            return (
              <ChatSearchHitRow
                hit={item.hit}
                hostName={hostName(item.hit.hostId, serverNames.get(item.hit.hostId) ?? null)}
                testID={item.local ? 'chat-search-local-hit' : 'chat-search-hit'}
              />
            );
          }
          case 'empty':
            return (
              <EmptyState
                icon={MessageCircle}
                title={EMPTY_STATES.chatSearch.title}
                body={EMPTY_STATES.chatSearch.body}
              />
            );
          case 'error':
            return (
              <Text testID="chat-search-error" style={{ ...quiet, ...noteRow, color: colors.red }}>
                {chatSearchFailed(item.message)}
              </Text>
            );
          case 'more':
            return (
              <Pressable
                testID="chat-search-more"
                onPress={search.loadMore}
                disabled={item.busy}
                accessibilityRole="button"
                style={{ ...noteRow, alignItems: 'center', opacity: item.busy ? 0.5 : 1 }}
              >
                <Text style={{ ...typography.label, color: colors.leafSoft }}>
                  {item.busy ? CHATS_SEARCHING : CHATS_SEARCH_MORE}
                </Text>
              </Pressable>
            );
          case 'host':
            return (
              <Text
                testID={`chat-search-host-${item.host.hostId}`}
                style={{ ...quiet, ...noteRow }}
              >
                {item.text}
              </Text>
            );
        }
      }}
    />
  );
}

export default function ChatsScreen(): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  // The status-bar ready chip opens `patch://chats?view=unread` (spec/15 § Ready
  // chip): land on the Unread view, then drop the param so it is not re-applied.
  const { view: linkedView } = useLocalSearchParams<{ view?: string }>();
  React.useEffect(() => {
    if (linkedView !== 'unread') return;
    const ui = useUiStore.getState();
    applySidebarView('unread', {
      setBatchMode: (on) => useBatchStore.getState().setMode(on ? 'batch' : 'regular'),
      setAttentionOnly: ui.setAttentionOnly,
      setStateFilter: ui.setStateFilter,
    });
    router.setParams({ view: undefined });
  }, [linkedView, router]);
  // Hidden, Snoozed and Archived are COLLAPSED by default (§§5–7) — they are
  // cold storage, and their header count says what is in them without opening.
  // Every toggle is remembered across launches.
  const [open, setOpen] = React.useState<Open>(() => ({
    hidden: getSectionOpen('hidden', false),
    snoozed: getSectionOpen('snoozed', false),
    archived: getSectionOpen('archived', false),
  }));
  // Search (spec/15 ## Chats tab § Search, spec/03 § Chat search): `searching`
  // is whether the header shows the field. A query long enough to send
  // (CHAT_SEARCH_MIN_QUERY) swaps the list for the server's results; a single
  // character cannot be sent, so it keeps the instant local filter over the
  // sections rather than doing nothing while the user is mid-word.
  const [searching, setSearching] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const counts = useSectionCounts();
  // Hidden and archived rows are not in the cold-start roster; fetch each
  // whenever it could be drawn — its section is open, or a search covers it.
  const { loadMore: loadMoreHidden } = useHiddenChats(open.hidden || searching);
  const { loadMore: loadMoreArchived } = useArchivedChats(open.archived || searching);

  // Batch mode (spec/15 § Batch view): the `Batch` tab swaps the whole column
  // for BatchView, which owns its own scroll region — the Chats tab's own
  // FlatList/search is simply not rendered while it is active.
  const managerOn = useExperimental('experimentalManager');
  const { running: batchRunning, shown: batchMode } = useBatchView();

  // Needs-attention mode (spec/15 § Needs attention). Opening a row marks it
  // read, which would ordinarily drop it out of the filter the instant you
  // tap it — the row you're looking at vanishes under your thumb. Instead it
  // is HELD: kept in the filtered list (greyed like any other read row) until
  // you navigate to a DIFFERENT chat. Mirrors the web sidebar's own held-row
  // effect (`packages/web/src/components/Sidebar.tsx`) exactly, keyed off the
  // same `activeChatId` this app already tracks on chat-detail mount/unmount.
  const attentionOnly = useUiStore((s) => s.attentionOnly);
  // The view dropdown's Working/Waiting on you/Failed options (spec/15 §
  // Chats tab). Mutually exclusive with `attentionOnly`/batch mode — the
  // dropdown only ever sets one of the three at a time (lib/sidebarView.ts).
  const stateFilter = useUiStore((s) => s.stateFilter);
  const grouping = useEffectiveGrouping();
  // Tasks grouping (spec/15 § Tasks grouping): the server's areas and tasks, plus
  // the screen's own bits — which areas are folded, and which add field is open.
  const taskAreas = useTasksStore((s) => s.areas);
  const taskList = useTasksStore((s) => s.tasks);
  const tasksLoaded = useTasksStore((s) => s.loaded);
  const tasksLoadError = useTasksStore((s) => s.loadError);
  const ticked = useTasksStore((s) => s.ticked);
  const [areaOpenMap, setAreaOpenMap] = React.useState<Record<string, boolean>>({});
  const areaOpen = React.useCallback(
    (id: string): boolean => areaOpenMap[id] ?? getSectionOpen(`area:${id}`, true),
    [areaOpenMap],
  );
  const [unsortedOpen, setUnsortedOpen] = React.useState(() =>
    getSectionOpen('unsortedTasks', true),
  );
  const [addingIn, setAddingIn] = React.useState<string | null>(null);
  const [addingArea, setAddingArea] = React.useState(false);
  const tasksInput = React.useMemo<TasksInput | null>(
    () =>
      grouping === 'tasks'
        ? {
            areas: taskAreas,
            tasks: taskList,
            loaded: tasksLoaded,
            loadError: tasksLoadError,
            areaOpen,
            unsortedOpen,
            ticked,
            addingIn,
          }
        : null,
    [
      grouping,
      taskAreas,
      taskList,
      tasksLoaded,
      tasksLoadError,
      areaOpen,
      unsortedOpen,
      ticked,
      addingIn,
    ],
  );
  // The list is rebuilt when a chat changes section or order. What a state filter, the
  // Unread view or status grouping read (badge, attention) is followed only while one is on.
  const structure = useRosterVersion();
  const status = useRosterVersion(
    'status',
    attentionOnly || stateFilter !== 'all' || grouping === 'status',
  );
  const activeChatId = useChatStore((s) => s.activeChatId);
  const [heldChatId, setHeldChatId] = React.useState<string | null>(null);
  const prevAttentionIdsRef = React.useRef<Set<string>>(new Set());
  const activeIsWorking = useChatStore((s) =>
    isRunning(activeChatId === null ? undefined : s.chats[activeChatId]),
  );
  React.useEffect(() => {
    const currentIds = new Set(roster.attention());
    if (
      attentionOnly &&
      activeChatId !== null &&
      !activeIsWorking &&
      prevAttentionIdsRef.current.has(activeChatId) &&
      !currentIds.has(activeChatId)
    ) {
      setHeldChatId(activeChatId);
    } else if (!attentionOnly || heldChatId !== activeChatId || activeIsWorking) {
      setHeldChatId(null);
    }
    prevAttentionIdsRef.current = currentIds;
  }, [status, attentionOnly, activeChatId, activeIsWorking, heldChatId]);
  const attentionMatches = React.useMemo(
    () =>
      attentionOnly ? (row: ChatRow) => needsAttention(row) || row.chatId === heldChatId : null,
    [attentionOnly, heldChatId],
  );

  const serverQuery = searching ? searchableQuery(query) : null;
  const items = React.useMemo(
    () =>
      buildSections(
        useChatStore.getState().chats,
        open,
        counts,
        query,
        attentionMatches,
        stateFilter,
        grouping,
        managerOn,
        tasksInput,
      ),
    // `structure` stands for the roster: it moves when a chat changes section,
    // order, attention or title, not on every streamed token.
    [
      structure,
      status,
      open,
      counts,
      query,
      attentionMatches,
      stateFilter,
      grouping,
      managerOn,
      tasksInput,
    ],
  );

  const toggle = (section: ChatsTabSection): void => {
    const next = !open[section];
    setSectionOpen(section, next);
    setOpen({ ...open, [section]: next });
  };

  // Shared by the header's close button and pressing a search result: either
  // way, search is done and the normal list should be what's there next.
  // The header's Archive button: archived is the last section of a long list,
  // so open it and scroll straight to its header instead of making the user
  // hunt for the collapsed row at the bottom.
  const listRef = React.useRef<FlatList<ListItem>>(null);
  const [jumpTo, setJumpTo] = React.useState<ChatsTabSection | null>(null);
  const showSection = (section: ChatsTabSection): void => {
    setSectionOpen(section, true);
    setOpen((o) => ({ ...o, [section]: true }));
    setJumpTo(section);
  };
  const showArchived = (): void => showSection('archived');
  const showSnoozed = (): void => showSection('snoozed');
  React.useEffect(() => {
    if (jumpTo === null || batchMode || serverQuery !== null) return;
    const index = items.findIndex(
      (i) => typeof i !== 'string' && i.kind === 'header' && i.toggle === jumpTo,
    );
    if (index < 0) return;
    setJumpTo(null);
    listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0 });
  }, [jumpTo, items, batchMode, serverQuery]);

  const closeSearch = (): void => {
    setQuery('');
    setSearching(false);
  };

  // Stable while the sections stay as they are, so the list's mounted rows do not draw again when the roster moves.
  const renderItem = React.useCallback(
    ({ item }: { item: ListItem }) => {
      // pinned / folder / hidden / archived rows are regular user chats — full
      // ChatRowItem (⋯ row-actions menu + long-press context sheet).
      if (typeof item === 'string') return <ChatRowItem chatId={item} />;
      if (item.kind === 'header') {
        const section = item.toggle;
        return (
          <Pressable
            onPress={section ? () => toggle(section) : undefined}
            disabled={!section}
            accessibilityRole={section ? 'button' : 'header'}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              paddingHorizontal: space.lg,
              paddingTop: space.lg,
              paddingBottom: space.sm,
            }}
          >
            <Text
              numberOfLines={1}
              ellipsizeMode="head"
              style={{ ...typography.sectionHeader, color: colors.ink3, flexShrink: 1 }}
            >
              {section ? `${item.label} ${open[section] ? '▾' : '▸'}` : item.label}
            </Text>
            {item.folder ? (
              <Pressable
                testID={`folder-snooze-${item.folder}`}
                accessibilityRole="button"
                accessibilityLabel={`Snooze all in project ${folderName(item.folder)}`}
                hitSlop={10}
                onPress={() =>
                  showSnoozeSheet({
                    kind: 'project',
                    folder: item.folder!,
                    name: folderName(item.folder!),
                  })
                }
                style={{ marginLeft: 'auto', paddingLeft: space.sm }}
              >
                <AlarmClock size={16} color={colors.ink3} />
              </Pressable>
            ) : null}
            {section && item.count !== undefined && item.count !== null ? (
              <Text
                testID={`${section}-count`}
                style={{ ...typography.meta, marginLeft: space.sm, color: colors.inkFaint }}
              >
                {item.count}
              </Text>
            ) : null}
          </Pressable>
        );
      }
      if (item.kind === 'tasks') {
        const e = item.entry;
        const newChatIn = (taskId: string): void =>
          router.push({ pathname: '/new-chat', params: { taskId } });
        switch (e.kind) {
          case 'area':
            return (
              <AreaHeader
                area={e.area}
                open={e.open}
                onToggle={() => {
                  setSectionOpen(`area:${e.area.id}`, !e.open);
                  setAreaOpenMap((m) => ({ ...m, [e.area.id]: !e.open }));
                }}
                onAdd={() => {
                  if (!e.open) {
                    setSectionOpen(`area:${e.area.id}`, true);
                    setAreaOpenMap((m) => ({ ...m, [e.area.id]: true }));
                  }
                  setAddingIn(e.area.id);
                }}
              />
            );
          case 'task':
            return (
              <TaskLine
                task={e.task}
                count={e.count}
                ticked={e.ticked}
                onNewChat={() => newChatIn(e.task.id)}
              />
            );
          case 'task-chat':
            return (
              <TaskChatBox ticked={e.ticked}>
                <ChatRowItem chatId={e.chatId} />
              </TaskChatBox>
            );
          case 'task-empty':
            return <TaskEmptyLine task={e.task} onNewChat={() => newChatIn(e.task.id)} />;
          case 'add-task':
            return (
              <AddTaskField
                onDone={(name) => {
                  setAddingIn(null);
                  if (name !== null) {
                    useTasksStore.getState().send({
                      kind: 'task.create',
                      id: newTaskId('task'),
                      areaId: e.areaId,
                      name,
                    });
                  }
                }}
              />
            );
          case 'new-area':
            return (
              <NewAreaLine
                adding={addingArea}
                onStart={() => setAddingArea(true)}
                onDone={(name) => {
                  setAddingArea(false);
                  if (name !== null) {
                    useTasksStore
                      .getState()
                      .send({ kind: 'area.create', id: newTaskId('area'), name });
                  }
                }}
              />
            );
          case 'unsorted':
            return (
              <UnsortedHeader
                open={e.open}
                onToggle={() => {
                  setSectionOpen('unsortedTasks', !e.open);
                  setUnsortedOpen(!e.open);
                }}
              />
            );
          case 'unsorted-chat':
            return <UnsortedRow chatId={e.chatId} />;
          case 'tasks-loading':
            return <TasksNote testID="tasks-loading" text="Loading tasks…" />;
          case 'tasks-error':
            return (
              <TasksNote testID="tasks-error" error text={`Tasks unavailable: ${e.message}`} />
            );
        }
      }
      if (item.kind === 'search-empty') {
        return (
          <EmptyState
            icon={MessageCircle}
            title={EMPTY_STATES.chatSearch.title}
            body={EMPTY_STATES.chatSearch.body}
          />
        );
      }
      if (item.kind === 'snoozed-section') {
        return <SnoozedSection chatIds={item.chatIds} />;
      }
      if (item.kind === 'project-snoozed') {
        return (
          <ProjectSnoozedRow
            folder={item.folder}
            count={item.count}
            back={item.back}
            onPress={showSnoozed}
          />
        );
      }
      if (item.kind === 'chats-empty') {
        return (
          <EmptyState
            icon={MessageCircle}
            title={EMPTY_STATES.chats.title}
            body={EMPTY_STATES.chats.body}
            action={{ label: 'New chat', onPress: () => router.push('/new-chat') }}
          />
        );
      }
      if (item.kind === 'attention-empty') {
        return (
          <EmptyState
            icon={Inbox}
            title={EMPTY_STATES.attentionEmpty.title}
            body={EMPTY_STATES.attentionEmpty.body}
          />
        );
      }
      return <ManagerRow chatId={item.chatId} />;
    },
    [open, router, addingArea],
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.paper }}>
      <ChatsHeader
        searching={searching}
        query={query}
        onQuery={setQuery}
        onOpenSearch={() => setSearching(true)}
        onCloseSearch={closeSearch}
        onShowArchived={showArchived}
      />
      {batchRunning ? null : <SidebarViewRow />}
      <OfflineBanner />
      <AppUpdateBanner />
      <HostUpdateStuckBanner />
      {batchMode ? (
        <BatchView />
      ) : serverQuery !== null ? (
        <SearchResults query={serverQuery} />
      ) : (
        <FlatList
          ref={listRef}
          data={items}
          onScrollToIndexFailed={({ index }) => {
            // Rows vary in height, so the target may not be measured yet: scroll
            // to the end (archived is the last section) and retry.
            listRef.current?.scrollToEnd({ animated: false });
            setTimeout(() => listRef.current?.scrollToIndex({ index, animated: true }), 100);
          }}
          onEndReached={() => {
            if (open.hidden) loadMoreHidden();
            if (open.archived) loadMoreArchived();
          }}
          onEndReachedThreshold={1}
          keyboardShouldPersistTaps="handled"
          keyExtractor={listItemKey}
          renderItem={renderItem}
          ListEmptyComponent={
            <EmptyState
              icon={MessageCircle}
              title={EMPTY_STATES.chats.title}
              body={EMPTY_STATES.chats.body}
              action={{ label: 'New chat', onPress: () => router.push('/new-chat') }}
            />
          }
        />
      )}
    </View>
  );
}
