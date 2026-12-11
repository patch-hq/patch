import type { ChatRow } from '../types.js';

/** Fields a snapshot row may omit; omitted means "keep what is known". */
type Omittable =
  | 'preview'
  | 'goal'
  | 'goalProgress'
  | 'lastGoal'
  | 'goalQueue'
  | 'goalReminderEvery'
  | 'goalCheckInEvery'
  | 'reminder'
  | 'reminderEvery'
  | 'pendingWake'
  | 'todos'
  | 'statusSummary'
  | 'statusKind'
  | 'statusDeclared'
  | 'snoozedUntil'
  | 'jobId'
  | 'model'
  | 'effort'
  | 'lastUserActivity'
  | 'createdAt'
  | 'continuedFrom'
  | 'continuedIn';

/** A chat row as the server sends it (REST snapshot); local-only fields are not part of it. */
export type RowInput = Omit<ChatRow, Omittable | 'lastReadSeq' | 'pendingPermissions' | 'lastSeq'> &
  Partial<Pick<ChatRow, Omittable>>;

export function emptyRow(chatId: string, folder: string): ChatRow {
  return {
    chatId,
    name: null,
    hostId: '',
    folder,
    permissionMode: 'auto',
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastUserActivity: 0,
    // -1: nothing read yet (real stream seqs are >= 0).
    lastReadSeq: -1,
    preview: null,
    goal: null,
    goalProgress: null,
    lastGoal: null,
    goalQueue: [],
    goalReminderEvery: null,
    goalCheckInEvery: null,
    reminder: null,
    reminderEvery: null,
    pendingWake: null,
    todos: [],
    statusSummary: null,
    statusKind: null,
    statusDeclared: null,
    snoozedUntil: null,
    snoozeRecords: [],
    runningSince: null,
    hidden: false,
    pendingPermissions: [],
    lastSeq: 0,
    jobId: null,
    model: null,
    effort: null,
    // null is unknown, not zero.
    backgroundTasks: null,
    runningAgents: null,
    context: null,
    providerContext: {},
  };
}

/** Field-by-field comparison; every field is a primitive bar `pendingPermissions`, which is replaced wholesale. */
function sameRow(a: ChatRow, b: ChatRow): boolean {
  const keys = Object.keys(a) as Array<keyof ChatRow>;
  if (keys.length !== Object.keys(b).length) return false;
  for (const k of keys) if (a[k] !== b[k]) return false;
  return true;
}

/**
 * A commit that changes no row must not invalidate the chat list (spec/14 §
 * Sidebar): keep the previous row object where field-identical, and the
 * previous container when nothing changed at all.
 */
export function reuseUnchangedRows(
  prev: Record<string, ChatRow>,
  next: Record<string, ChatRow>,
): Record<string, ChatRow> {
  const nextKeys = Object.keys(next);
  let changed = nextKeys.length !== Object.keys(prev).length;
  for (const id of nextKeys) {
    const before = prev[id];
    const after = next[id];
    if (before === undefined || after === undefined) {
      changed = true;
      continue;
    }
    if (before === after) continue;
    if (sameRow(before, after)) next[id] = before;
    else changed = true;
  }
  return changed ? next : prev;
}

/** The sidebar sort key only moves forward: an older snapshot must not drag a row back down. */
export function snapshotUserActivity(
  r: { lastUserActivity?: number; lastUpdated: number },
  existing: ChatRow | undefined,
): number {
  return Math.max(r.lastUserActivity ?? r.lastUpdated, existing?.lastUserActivity ?? 0);
}

/** The server says nothing is in flight on the chat (spec/05 § Chat status). */
export function isSettled(state: string | undefined): boolean {
  return state !== undefined && state !== 'running' && state !== 'waiting_for_user';
}

/**
 * Fold `incoming` over a row: a field that is omitted (`undefined`) keeps the
 * known value; `null`, `[]`, `0` and `false` are meaningful and replace it.
 */
export function mergeRow(existing: ChatRow, incoming: Partial<ChatRow>): ChatRow {
  const next: Record<string, unknown> = { ...existing };
  for (const [k, v] of Object.entries(incoming)) if (v !== undefined) next[k] = v;
  return next as unknown as ChatRow;
}

/**
 * Fold a REST snapshot row into the store. Local-only state (read watermark,
 * live seq, pending permissions a newer snapshot does not show answered) survives; `persistedRead` is the watermark
 * saved by an earlier visit and never lowers the in-memory one.
 */
export function mergeSnapshotRow(
  existing: ChatRow | undefined,
  r: RowInput,
  persistedRead: number | undefined,
): ChatRow {
  const base = existing ?? emptyRow(r.chatId, r.folder);
  // A newer snapshot that no longer says the chat waits on the user means its
  // requests were answered, maybe elsewhere while this surface was away.
  const answered =
    existing !== undefined &&
    r.lastUpdated > existing.lastUpdated &&
    r.chatStatus?.state !== 'waiting_for_user';
  const merged = mergeRow(base, {
    ...r,
    // The host captures the preview once and never clears it.
    preview: r.preview ?? undefined,
    lastUserActivity: snapshotUserActivity(r, existing),
    lastReadSeq: Math.max(base.lastReadSeq, persistedRead ?? base.lastReadSeq),
    ...(existing ? { awaitingState: false } : {}),
    ...(answered ? { pendingPermissions: [] } : {}),
  });
  return merged;
}

/** Row fields `chat.state` carries as-is: omitted keeps the known value, `null` is meaningful. */
const STATE_PASSTHROUGH = [
  'permissionMode',
  'lastUpdated',
  'goal',
  'goalProgress',
  'lastGoal',
  'goalQueue',
  'goalReminderEvery',
  'goalCheckInEvery',
  'reminder',
  'reminderEvery',
  'pendingWake',
  'todos',
  'snoozedUntil',
  'snoozeRecords',
  'snoozeShown',
  'runningSince',
  'hidden',
  'statusSummary',
  'statusKind',
  'statusDeclared',
  'waitingForWakeSince',
  'model',
  'account',
  'preferredAccountId',
  'effort',
  'backgroundTasks',
  'runningAgents',
  'context',
  'chatStatus',
] as const;

/** Fields where a `null` from the host also means "nothing new" (it never clears them). */
const STATE_NULL_KEEPS = [
  'status',
  'pinned',
  'pinnedAt',
  'disabled',
  'name',
  'preview',
  'folder',
  'lastUserActivity',
  'createdAt',
  'continuedFrom',
  'continuedIn',
] as const;

type StateFields = Partial<
  Pick<ChatRow, (typeof STATE_PASSTHROUGH)[number] | (typeof STATE_NULL_KEEPS)[number]>
>;

/** The row fields a `chat.state` event states, ready for `mergeRow`. */
export function stateRowFields(event: StateFields): Partial<ChatRow> {
  const out: Record<string, unknown> = {};
  for (const k of STATE_PASSTHROUGH) if (event[k] !== undefined) out[k] = event[k];
  for (const k of STATE_NULL_KEEPS) if (event[k] != null) out[k] = event[k];
  return out as Partial<ChatRow>;
}
