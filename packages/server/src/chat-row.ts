// How a host's frames change a chat's row. Pure: the row before, the frame and the time in; the row after out.

import { rootBranch, rootBranchId } from '@patch/wire';
import type {
  ChatBranchesEvent,
  ChatStateEvent,
  ChatSummary,
  PersonField,
  WireEvent,
} from '@patch/wire';

type Spawned = Extract<WireEvent, { type: 'chat.spawned' }>;

/** The row of a chat only `chat.spawned` has reported: nothing but where it lives. */
export function spawnedRow(
  event: Pick<Spawned, 'chatId' | 'hostId' | 'folder' | 'parentChatId' | 'subagentOf'> & {
    model?: string;
  },
  jobId: string | null,
  now: number,
): ChatSummary {
  return {
    chatId: event.chatId,
    name: null,
    preview: null,
    goalSet: null,
    reminder: null,
    statusSummary: null,
    statusKind: null,
    statusDeclared: null,
    statusItems: [],
    pendingWake: null,
    todos: [],
    decisions: [],
    hostId: event.hostId,
    permissionMode: 'auto',
    folder: event.folder,
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    snoozedUntil: null,
    snoozeRecords: [],
    runningSince: null,
    hidden: false,
    lastUpdated: now,
    lastActivityAt: now,
    lastUserActivity: 0,
    jobId,
    model: event.model ?? null,
    effort: null,
    // Nothing has reported on this chat's background work yet: unknown, which is not none.
    backgroundTasks: null,
    runningAgents: null,
    context: null,
    branches: [rootBranch(event.chatId, now)],
    activeBranchId: rootBranchId(event.chatId),
    chatStatus: { state: 'idle', since: now },
    ...(event.parentChatId !== undefined ? { parentChatId: event.parentChatId } : {}),
    ...(event.subagentOf !== undefined ? { subagentOf: event.subagentOf } : {}),
  };
}

/** The `chat.branches` a surface learns a chat's tracks from, as the server holds them. */
export function branchesEventOf(
  row: Pick<ChatSummary, 'chatId' | 'branches' | 'activeBranchId'>,
): ChatBranchesEvent {
  return {
    type: 'chat.branches',
    chatId: row.chatId,
    activeBranchId: row.activeBranchId,
    branches: row.branches,
  };
}

/**
 * `archivedAt` and `deletedAt` for a row that takes `status`: stamped now when a chat the server already held
 * enters the status, kept while it stays, absent otherwise. A row that only `chat.spawned` made (no
 * `createdAt`) has reported no status yet, so the first it reports is how the server finds the chat, not a change.
 */
export function lifecycleStamps(
  existing: ChatSummary,
  status: ChatSummary['status'],
  now: number,
): Pick<ChatSummary, 'archivedAt' | 'deletedAt'> {
  const stamp = (kind: 'archived' | 'deleted', held: number | undefined): number | undefined => {
    if (status !== kind || existing.createdAt === undefined) return undefined;
    return existing.status === kind ? held : now;
  };
  const archivedAt = stamp('archived', existing.archivedAt);
  const deletedAt = stamp('deleted', existing.deletedAt);
  return {
    ...(archivedAt !== undefined ? { archivedAt } : {}),
    ...(deletedAt !== undefined ? { deletedAt } : {}),
  };
}

type State = Extract<WireEvent, { type: 'chat.state' }>;

/** A host's frame with the row's word for every field the server or a person decides, never the host's. */
export function withServerFields(event: State, row: ChatSummary): State {
  const {
    chatStatus: _status,
    feedPos: _pos,
    archivedAt: _archived,
    deletedAt: _deleted,
    ...facts
  } = event;
  void [_status, _pos, _archived, _deleted];
  return {
    ...facts,
    ...(row.chatStatus ? { chatStatus: row.chatStatus } : {}),
    ...(row.feedPos !== undefined ? { feedPos: row.feedPos } : {}),
    ...(row.continuedFrom !== undefined ? { continuedFrom: row.continuedFrom } : {}),
    ...(row.continuedIn !== undefined ? { continuedIn: row.continuedIn } : {}),
    status: row.status,
    ...(row.archivedAt !== undefined ? { archivedAt: row.archivedAt } : {}),
    ...(row.deletedAt !== undefined ? { deletedAt: row.deletedAt } : {}),
    pinned: row.pinned,
    pinnedAt: row.pinnedAt,
    snoozedUntil: row.snoozedUntil,
    hidden: row.hidden,
  };
}

/**
 * The row a host's `chat.state` makes of the one before. A field the frame leaves out is unchanged; one it
 * carries as `null` is cleared. Server-owned fields (links, job, feed position) are never the host's. The `held`
 * fields are a person's change the host had not applied when it made the frame.
 */
export function rowOnState(
  was: ChatSummary,
  e: State,
  now: number,
  held: ReadonlySet<PersonField>,
): ChatSummary {
  // A held field keeps the row's value: the host made this frame before it applied a person's change to it.
  const fromHost = <T>(field: PersonField, reported: T, kept: T): T =>
    held.has(field) ? kept : reported;
  const status = fromHost('status', e.status ?? was.status, was.status);
  const lastMessageSeq = Math.max(was.lastMessageSeq ?? -1, e.lastMessageSeq ?? -1);
  const lastActivityAt = e.lastActivityAt ?? was.lastActivityAt;
  const createdAt = e.createdAt ?? was.createdAt;
  const folderUntrusted = e.folderUntrusted ?? was.folderUntrusted;
  const disabledTools = e.disabledTools ?? was.disabledTools;
  const folderCanUntrust = e.folderCanUntrust ?? was.folderCanUntrust;
  // A subagent that was spun off stops saying so: the frame names its parent while it still is one.
  const { archivedAt: _archived, deletedAt: _deleted, subagentOf: _agent, ...kept } = was;
  void [_archived, _deleted, _agent];
  return {
    ...kept,
    name: e.name ?? was.name,
    preview: e.preview ?? was.preview,
    lastMessagePreview:
      e.lastMessagePreview !== undefined ? e.lastMessagePreview : (was.lastMessagePreview ?? null),
    lastSeq: Math.max(was.lastSeq ?? 0, e.lastSeq ?? 0),
    ...(lastMessageSeq >= 0 ? { lastMessageSeq } : {}),
    goalSet: e.goalSet !== undefined ? e.goalSet : was.goalSet,
    reminder: e.reminder !== undefined ? e.reminder : was.reminder,
    statusSummary: e.statusSummary !== undefined ? e.statusSummary : was.statusSummary,
    statusKind: e.statusKind !== undefined ? e.statusKind : was.statusKind,
    statusDeclared: e.statusDeclared !== undefined ? e.statusDeclared : was.statusDeclared,
    // The items belong to the summary they came with: a new summary replaces them.
    statusItems: e.statusSummary !== undefined ? (e.statusItems ?? []) : was.statusItems,
    pendingWake: e.pendingWake !== undefined ? e.pendingWake : was.pendingWake,
    todos: e.todos ?? was.todos,
    decisions: e.decisions ?? was.decisions,
    hostId: was.hostId || (e.hostId ?? ''),
    permissionMode: e.permissionMode,
    folder: e.folder ?? was.folder,
    ...(folderUntrusted !== undefined ? { folderUntrusted } : {}),
    ...(folderCanUntrust !== undefined ? { folderCanUntrust } : {}),
    ...(disabledTools !== undefined ? { disabledTools } : {}),
    status,
    ...lifecycleStamps(was, status, now),
    pinned: fromHost('pinned', e.pinned ?? was.pinned, was.pinned),
    pinnedAt: fromHost(
      'pinned',
      e.pinnedAt !== undefined ? e.pinnedAt : was.pinnedAt,
      was.pinnedAt,
    ),
    disabled: e.disabled ?? was.disabled,
    snoozedUntil: fromHost(
      'snoozedUntil',
      e.snoozedUntil !== undefined ? e.snoozedUntil : was.snoozedUntil,
      was.snoozedUntil,
    ),
    snoozeRecords: e.snoozeRecords ?? was.snoozeRecords,
    runningSince: e.runningSince !== undefined ? e.runningSince : was.runningSince,
    hidden: fromHost('hidden', e.hidden ?? was.hidden, was.hidden),
    lastUpdated: e.lastUpdated,
    ...(lastActivityAt !== undefined ? { lastActivityAt } : {}),
    // The spawned row seeds this at 0, which is never a real time: `||` lets the first real frame replace it.
    lastUserActivity: e.lastUserActivity || was.lastUserActivity || e.lastUpdated,
    ...(createdAt !== undefined ? { createdAt } : {}),
    model: e.model !== undefined ? e.model : was.model,
    effort: e.effort !== undefined ? e.effort : was.effort,
    // `0` is meaningful (the last task finished); only an absent field keeps what was known.
    backgroundTasks: e.backgroundTasks !== undefined ? e.backgroundTasks : was.backgroundTasks,
    runningAgents: e.runningAgents !== undefined ? e.runningAgents : was.runningAgents,
    context: e.context !== undefined ? e.context : was.context,
    ...(e.screen !== undefined
      ? { screen: e.screen }
      : was.screen !== undefined
        ? { screen: was.screen }
        : {}),
    ...(e.session !== undefined ? { session: e.session } : {}),
    ...(e.subagentOf !== undefined ? { subagentOf: e.subagentOf } : {}),
  };
}

/** The `chat.state` a surface needs to draw this row as the server holds it. */
export function stateEventOf(
  row: ChatSummary,
  turn: Pick<ChatStateEvent, 'turnOrigin' | 'stoppedBy' | 'turnSummary'> | undefined,
  readSeq: number | undefined,
): ChatStateEvent {
  return {
    ...(turn ?? {}),
    type: 'chat.state',
    chatId: row.chatId,
    hostId: row.hostId,
    permissionMode: row.permissionMode,
    status: row.status,
    lastUpdated: row.lastUpdated,
    ...(row.lastActivityAt !== undefined ? { lastActivityAt: row.lastActivityAt } : {}),
    name: row.name,
    preview: row.preview,
    ...(row.lastMessagePreview !== undefined ? { lastMessagePreview: row.lastMessagePreview } : {}),
    ...((row.lastSeq ?? 0) > 0 ? { lastSeq: row.lastSeq } : {}),
    ...(row.lastMessageSeq !== undefined ? { lastMessageSeq: row.lastMessageSeq } : {}),
    ...(readSeq !== undefined ? { readSeq } : {}),
    // `folder` on the wire is min(1), so an empty one is left out rather than rejected by decode.
    ...(row.folder ? { folder: row.folder } : {}),
    ...(row.folderUntrusted !== undefined ? { folderUntrusted: row.folderUntrusted } : {}),
    ...(row.folderCanUntrust !== undefined ? { folderCanUntrust: row.folderCanUntrust } : {}),
    ...(row.disabledTools !== undefined ? { disabledTools: row.disabledTools } : {}),
    pinned: row.pinned,
    pinnedAt: row.pinnedAt,
    snoozedUntil: row.snoozedUntil,
    snoozeRecords: row.snoozeRecords,
    runningSince: row.runningSince,
    hidden: row.hidden,
    ...(row.chatStatus ? { chatStatus: row.chatStatus } : {}),
    ...(row.feedPos !== undefined ? { feedPos: row.feedPos } : {}),
    ...(row.subagentOf !== undefined ? { subagentOf: row.subagentOf } : {}),
    goalSet: row.goalSet,
    reminder: row.reminder,
    statusSummary: row.statusSummary,
    statusKind: row.statusKind,
    statusDeclared: row.statusDeclared,
    statusItems: row.statusItems,
    todos: row.todos,
    decisions: row.decisions,
    pendingWake: row.pendingWake,
    ...(row.model ? { model: row.model } : {}),
    effort: row.effort,
    ...(typeof row.backgroundTasks === 'number' ? { backgroundTasks: row.backgroundTasks } : {}),
    ...(typeof row.runningAgents === 'number' ? { runningAgents: row.runningAgents } : {}),
    context: row.context,
    ...(row.screen !== undefined ? { screen: row.screen } : {}),
    ...(row.session !== undefined ? { session: row.session } : {}),
    disabled: row.disabled,
    lastUserActivity: row.lastUserActivity,
    ...(row.createdAt !== undefined ? { createdAt: row.createdAt } : {}),
    ...(row.continuedFrom !== undefined ? { continuedFrom: row.continuedFrom } : {}),
    ...(row.continuedIn !== undefined ? { continuedIn: row.continuedIn } : {}),
    ...(row.archivedAt !== undefined ? { archivedAt: row.archivedAt } : {}),
    ...(row.deletedAt !== undefined ? { deletedAt: row.deletedAt } : {}),
    ...(row.messageCount !== undefined ? { messageCount: row.messageCount } : {}),
  };
}
