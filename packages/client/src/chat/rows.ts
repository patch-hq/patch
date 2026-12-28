import type { ChatRow } from './row.js';

/** Fields a snapshot row may omit; omitted means "keep what is known". */
type Omittable =
  | 'preview'
  | 'goalSet'
  | 'disabled'
  | 'reminder'
  | 'reminderEvery'
  | 'pendingWake'
  | 'todos'
  | 'decisions'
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
export type RowInput = Omit<ChatRow, Omittable | 'pendingPermissions' | 'lastSeq' | 'lastReply'> &
  Partial<Pick<ChatRow, Omittable>> & {
    /** The server's mirror of the latest agent message and its seq; folded into `lastReply` and `lastSeq`. */
    lastMessagePreview?: string | null;
    lastSeq?: number;
  };

/** A row for a chat whose host is known: nothing creates a row without one. */
export function newRow(chatId: string, hostId: string, folder: string): ChatRow {
  return {
    chatId,
    name: null,
    hostId,
    folder,
    permissionMode: 'auto',
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastActivityAt: 0,
    lastUserActivity: 0,
    preview: null,
    lastReply: null,
    goalSet: null,
    reminder: null,
    reminderEvery: null,
    pendingWake: null,
    todos: [],
    decisions: [],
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
  };
}

/** Whether `b` holds the same row as `a`, field by field; every field is a primitive bar `pendingPermissions`, which is replaced wholesale. */
export function sameRow(a: ChatRow | undefined, b: ChatRow): boolean {
  if (a === undefined) return false;
  const keys = Object.keys(b) as Array<keyof ChatRow>;
  return keys.length === Object.keys(a).length && keys.every((k) => a[k] === b[k]);
}

/** The sidebar sort key only moves forward: an older snapshot must not drag a row back down. */
function snapshotUserActivity(
  r: { lastUserActivity?: number },
  existing: ChatRow | undefined,
): number {
  return Math.max(r.lastUserActivity ?? 0, existing?.lastUserActivity ?? 0);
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
 * Fold a REST snapshot row into the store. Local-only state (live seq, pending
 * permissions a newer snapshot does not show answered) survives, and a snapshot
 * older than the row holds does not roll live status back.
 */
export function mergeSnapshotRow(existing: ChatRow | undefined, r: RowInput): ChatRow {
  const base = existing ?? newRow(r.chatId, r.hostId, r.folder);
  const { lastMessagePreview, lastSeq: rosterSeq, ...fields } = r;
  const live = existing !== undefined && existing.lastUpdated > r.lastUpdated;
  // A newer snapshot that no longer says the chat waits on the user means its
  // requests were answered, maybe elsewhere while this surface was away.
  const answered =
    existing !== undefined &&
    r.lastUpdated > existing.lastUpdated &&
    r.chatStatus?.state !== 'waiting_for_user';
  return mergeRow(base, {
    ...fields,
    ...(live
      ? {
          chatStatus: existing.chatStatus,
          screen: existing.screen,
          decisions: existing.decisions,
          permissionMode: existing.permissionMode,
          lastUpdated: existing.lastUpdated,
          hidden: existing.hidden,
          folderUntrusted: existing.folderUntrusted,
          folderCanUntrust: existing.folderCanUntrust,
          disabledTools: existing.disabledTools,
          snoozedUntil: existing.snoozedUntil,
          snoozeRecords: existing.snoozeRecords,
        }
      : {}),
    // The host captures the preview once and never clears it; `null` tasks is "not measured", not zero.
    preview: r.preview ?? undefined,
    backgroundTasks: r.backgroundTasks ?? undefined,
    lastUserActivity: live ? existing.lastUserActivity : snapshotUserActivity(r, existing),
    lastSeq: Math.max(base.lastSeq, rosterSeq ?? 0),
    ...(lastMessagePreview != null && (rosterSeq ?? 0) >= base.lastSeq
      ? { lastReply: lastMessagePreview }
      : {}),
    ...(existing ? { awaitingState: false } : {}),
    ...(answered ? { pendingPermissions: [] } : {}),
    ...(!live && isSettled(r.chatStatus?.state) ? { openCallIds: [] } : {}),
  });
}

/** Row fields `chat.state` carries as-is: omitted keeps the known value, `null` is meaningful. */
const STATE_PASSTHROUGH = [
  'hostId',
  'permissionMode',
  'lastUpdated',
  'goalSet',
  'reminder',
  'reminderEvery',
  'pendingWake',
  'todos',
  'decisions',
  'snoozedUntil',
  'snoozeRecords',
  'runningSince',
  'hidden',
  'folderUntrusted',
  'folderCanUntrust',
  'disabledTools',
  'statusSummary',
  'statusItems',
  'statusKind',
  'statusDeclared',
  'waitingForWakeSince',
  'model',
  'account',
  'preferredAccountId',
  'effort',
  'backgroundTasks',
  'runningAgents',
  'screen',
  'context',
  'chatStatus',
  'readSeq',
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
  'lastActivityAt',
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
