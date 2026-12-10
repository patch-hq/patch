import type {
  ChatGoalEvent,
  GoalTriggerKind,
  AttachmentRef,
  MessageCompaction,
  PermissionMode,
  QueueDelivery,
  RecoveryLine,
  SystemContextItem,
} from '../index.js';

/** One run of a turn (spec/12); `seq` is the user `chat.message` it was persisted under. */
export interface TurnAttempt {
  seq: number;
  /** A retry asked for but not yet echoed by the host; its seq is past every real one. */
  pending?: true;
  /** Set only on an attempt that ended in failure. */
  error?: string;
  errorCode?: string;
}

/**
 * One thing the chat's log says happened, as every surface draws it. Holds only
 * facts the server also knows: anything a surface knows alone (a send still
 * uploading, a hook's advice) lives with the surface and joins by `localId`.
 */
export interface Entry {
  /** Identity of this entry for as long as it exists; never reused, never positional. */
  key: string;
  /** The log's own number for it. `OUT_OF_BAND_SEQ` for an error raised outside any chat. */
  seq: number;
  /** Where it sits: `seq`, except an out-of-band error, which sits after what was held when it came. */
  rank: number;
  /** Which attempt of a re-sent turn it belongs to; absent when the turn ran once. */
  attempt?: number;
  /** Carries a provider id, so an edit or side thread can fork here. */
  branchable?: boolean;
  kind:
    | 'message'
    | 'tool_call'
    | 'tool_result'
    | 'system'
    | 'permission'
    | 'artifact'
    | 'error'
    | 'compaction'
    | 'permission_mode'
    | 'handoff'
    | 'handoff_link'
    | 'session_gone'
    | 'note'
    | 'goal_event';
  role?: 'user' | 'assistant' | 'system';
  content?: string;
  /** The chat a `handoff_link` row points at (spec/04 § Handoff budget). */
  linkedChatId?: string;
  /** The label of a `note` entry; `content` is the text the model was sent. */
  noteLabel?: string;
  /** Figures behind a `compaction` entry; `content` is the host's one-line record. */
  compaction?: MessageCompaction;
  /** Legacy: leading `<system-reminder>` blocks captured out of `content`. */
  systemContext?: SystemContextItem[];
  permissionMode?: PermissionMode;
  /** Claude Code made the permission-mode change itself rather than a person. */
  permissionModeChangeAutomatic?: boolean;
  /** Machine-readable half of an `error` entry; `content` is the human half. */
  errorCode?: string;
  tool?: string;
  toolArgs?: unknown;
  toolResult?: unknown;
  /** The result came back as an error. */
  toolIsError?: boolean;
  callId?: string;
  /** tool_call only: when the call really started. */
  startedAt?: number;
  requestId?: string;
  permissionDescription?: string;
  permissionResolved?: 'approve' | 'deny';
  /** Approved by the user, then resolved as a deny by an interrupt before it landed. */
  permissionCancelled?: boolean;
  permissionAnswers?: Record<string, string>;
  /** When the host resolves the request itself, and the window it was given. */
  permissionExpiry?: { at: number; windowMs: number; paused?: boolean };
  artifactId?: string;
  artifactTitle?: string;
  artifactUrl?: string;
  artifactPath?: string;
  /** Set only while the turn is queued: the sender's idempotency key. */
  localId?: string;
  jobTrigger?: boolean;
  origin?: 'machine';
  hookTrigger?: { hooks: Array<{ hookId: string; hookName: string }> };
  goalTrigger?: { kind: GoalTriggerKind; reason: string };
  /** A `goal_event` entry: a goal starting, checked, met or impossible. */
  goalEvent?: ChatGoalEvent;
  /** The quiet "host was offline" line. */
  hostOffline?: { hostName: string; from: number; to: number };
  recovery?: RecoveryLine;
  /** A reply Claude Code wrote itself, not the agent speaking. */
  synthetic?: boolean;
  /** A `system` line marking a turn that moved to another account. */
  accountSwitch?: { from: string; to: string; until?: number };
  /** A request the call's voice agent handed to the chat's agent. */
  voiceHandoff?: boolean;
  branchSendBack?: { fromBranchId: string; fromBranchName: string | null };
  /** Words said in a call, transcribed. */
  voice?: boolean;
  /** A voice reply's words not yet said, or never said after the user cut in. */
  unspoken?: string;
  /** An assistant message still streaming in. */
  streaming?: boolean;
  /** A send this surface made and has not seen delivered, failed to deliver, or is still transcribing. */
  deliveryPending?: boolean;
  deliveryFailed?: boolean;
  transcribing?: boolean;
  /** Attachments of a send still uploading, or failed to (`failed`). */
  upload?: { done: number; total: number; failed: boolean };
  /** Parked behind a running turn. */
  queued?: boolean;
  queuedOwnTurn?: boolean;
  delivery?: QueueDelivery;
  /** Reached the agent at a tool boundary of the running turn; `midTurnStep` is the calls made by then. */
  midTurn?: boolean;
  midTurnStep?: number;
  /** Delivered and started, then failed generically. */
  turnFailed?: boolean;
  turnErrorMessage?: string;
  /** The `chat.error` seq that set `turnFailed`, to dedupe a redelivered failure. */
  turnFailedSeq?: number;
  /** Every attempt this turn has run as, oldest first; absent when run once. */
  attempts?: TurnAttempt[];
  /** A re-sent turn that has replies or a failure from an earlier attempt to page to. */
  pageable?: boolean;
  attachments?: AttachmentRef[];
  /** When the turn was actually written (`ChatMessageEvent.createdAt`). */
  messageAt?: number;
}

export const isTurnStart = (e: Pick<Entry, 'kind' | 'role' | 'midTurn' | 'queued'>): boolean =>
  e.kind === 'message' && e.role === 'user' && e.midTurn !== true && e.queued !== true;
