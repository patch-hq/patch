import type {
  AttachmentRef,
  ChatDelegateUpdateEvent,
  ChatVoiceHandoffEvent,
  MessageCompaction,
  PermissionMode,
  QueueDelivery,
  RecoveryLine,
  StoppedBy,
  SystemContextItem,
  TurnEndCause,
} from '@patch/wire';

/** One run of a turn (spec/12); `seq` is the user `chat.message` it was persisted under. */
export interface TurnAttempt {
  seq: number;
  /** A retry asked for but not yet echoed by the host; its seq is past every real one. */
  pending?: true;
  /** Set only on an attempt that ended in failure. */
  error?: string;
  errorCode?: string;
}

/** A file an outgoing turn carries, as the local copy in this browser. */
export interface LocalAttachment {
  name: string;
  kind: 'image' | 'file';
  /** Object URL of the local copy — images only. */
  url?: string;
}

/** A closed tool run's AI summary (spec/14 § Tool runs), or why there is none. */
export interface ToolRunSummary {
  /** The run's call ids, in order — the run this labels. */
  callIds: string[];
  /** Null exactly when generation failed; `error` then says why. */
  summary: string | null;
  error?: string;
  /** The run is still open and `summary` narrates it as it happens; the closed label replaces it. */
  live?: boolean;
}

/** Where a voice hand-off stands (spec/14 § Main chat panel — Hand-off rows). */
export type VoiceHandoffView = Omit<ChatVoiceHandoffEvent, 'type' | 'chatId' | 'branchId'>;

/** A `patch_delegate` subagent's live state, from `chat.delegate_update`. */
export interface DelegateUpdateInfo {
  label: string;
  status: ChatDelegateUpdateEvent['status'];
  /** Set while the subagent is parked on a usage limit; `resetsAt` is when it resumes. */
  outOfCredit?: { resetsAt?: number };
  /** Epoch ms the current run began (the host's `runStartedAt`). */
  since: number;
  /** Epoch ms the subagent last produced anything; the run start while quiet. Absent from older hosts. */
  lastActivityAt?: number;
  /** The current run is a follow-up wake of a settled subagent. */
  followUp?: boolean;
  /** The user paused it: alive and idle until resumed. */
  paused?: boolean;
  /** Model id it runs on; absent from older hosts. */
  model?: string;
}

/** One row of a chat's transcript. */
export interface ChatEventEntry {
  /** Source seq (or local timestamp for outgoing user messages). */
  seq: number;
  /** Carries a provider id, so an edit or side thread can fork here. */
  branchable?: boolean;
  kind:
    | 'message'
    | 'tool_call'
    | 'tool_result'
    | 'permission'
    | 'system'
    | 'artifact'
    | 'error'
    | 'compaction'
    | 'permission_mode'
    | 'handoff'
    | 'handoff_link'
    | 'session_gone'
    | 'note';
  /** The chat a `handoff_link` row points at (spec/04 § Handoff budget). */
  linkedChatId?: string;
  /** spec/04 § Notes to the agent — the label of a `note` entry; `content` is the text the model was sent. */
  noteLabel?: string;
  role?: 'user' | 'assistant' | 'system';
  content?: string;
  /** Figures behind a `compaction` entry; `content` is the host's one-line record. */
  compaction?: MessageCompaction;
  /** Legacy: leading `<system-reminder>` blocks captured out of `content`. */
  systemContext?: SystemContextItem[];
  /** The mode a `permission_mode` entry moved the chat to. */
  permissionMode?: PermissionMode;
  /** Claude Code made the change itself rather than a person. */
  permissionModeChangeAutomatic?: boolean;
  /** Machine-readable half of an `error` entry; `content` is the human half. */
  errorCode?: string;
  tool?: string;
  toolArgs?: unknown;
  toolResult?: unknown;
  /** The result came back as an error (`chat.tool_result.isError`). */
  toolIsError?: boolean;
  callId?: string;
  requestId?: string;
  permissionDescription?: string;
  permissionResolved?: 'approve' | 'deny';
  /** Approved by the user, then resolved as a deny by an interrupt before it landed. */
  permissionCancelled?: boolean;
  /** `AskUserQuestion` answers, kept so a resolved card survives a remount. */
  permissionAnswers?: Record<string, string>;
  /** When the host resolves the request itself, and the window it was given. */
  permissionExpiry?: { at: number; windowMs: number; paused?: boolean };
  /** Stable per source file: a republish updates this entry instead of stacking a card. */
  artifactId?: string;
  artifactTitle?: string;
  artifactUrl?: string;
  artifactPath?: string;
  /** Set on an optimistic outgoing user message; the persisted echo reconciles against it. */
  localId?: string;
  /** A job's own fire into the chat, not something the user typed. */
  jobTrigger?: boolean;
  /** Started by the host, not a person (self-wake, sweep nudge, delegate relay, todo advance). */
  origin?: 'machine';
  /** A `block` resubmit fired because a hook needed the agent to redo its answer. */
  hookTrigger?: { hooks: Array<{ hookId: string; hookName: string }> };
  /** A `not_met` resubmit fired by the goal evaluator; `content` is its reason. */
  goalTrigger?: { reason: string };
  /** The quiet "host was offline" line (wire `ChatMessageEvent.hostOffline`). */
  hostOffline?: { hostName: string; from: number; to: number };
  /** A recovery line the host wrote (wire `ChatMessageEvent.recovery`). */
  recovery?: RecoveryLine;
  /** A reply Claude Code wrote itself (`model: "<synthetic>"`), not the agent speaking. */
  synthetic?: boolean;
  /** A `system` line marking a turn that moved to another account — a status note, not a message. */
  accountSwitch?: boolean;
  /** A request the call's voice agent handed to the chat's agent; state is in `voiceHandoffs`. */
  voiceHandoff?: boolean;
  /** spec/04 § Send back — the row a side thread posted into this track (`ChatMessageEvent.branchSendBack`). */
  branchSendBack?: { fromBranchId: string; fromBranchName: string | null };
  /** Words said in a call, transcribed. */
  voice?: boolean;
  /** A voice reply's words not yet said, or never said after the user cut in. */
  unspoken?: string;
  /** `advise` outcomes for this sent message; client-local, never on the wire. */
  hookAdvise?: { hookId: string; hookName: string; analysis?: string }[];
  /** An assistant message still streaming in; the final `chat.message` (same seq) clears it. */
  streaming?: boolean;
  /** An outgoing voice-note turn still being transcribed. */
  transcribing?: boolean;
  /** Parked in the chat's queue behind a running turn. */
  queued?: boolean;
  /** On a queued turn: it needs a run of its own, so it waits for the running turn to end rather than a tool boundary. */
  queuedOwnTurn?: boolean;
  /** On a queued turn: when the server will put it in, as it last said (spec/04 § Message queueing). Absent from an older server. */
  delivery?: QueueDelivery;
  /** Reached the agent at a tool boundary of the running turn; `midTurnStep` is the tool calls made by then. */
  midTurn?: boolean;
  midTurnStep?: number;
  /** Local copies of the files the turn was sent with, so it shows before any upload lands. */
  localAttachments?: LocalAttachment[];
  /** Attachments still uploading, or failed to (`failed`). */
  upload?: { done: number; total: number; failed: boolean };
  /** Submitted but not yet observed to take effect. Distinct from `queued`. */
  deliveryPending?: boolean;
  /** Retries exhausted; the retry re-sends the same `localId`. */
  deliveryFailed?: boolean;
  /** Delivered and started, then failed generically; retry re-submits under a fresh `localId`. */
  turnFailed?: boolean;
  /** Host failure detail behind `turnFailed`, for a tooltip. */
  turnErrorMessage?: string;
  /** Every attempt this turn has run as, oldest first; absent when run once. */
  attempts?: TurnAttempt[];
  /** The `chat.error` seq that set `turnFailed`, to dedupe a redelivered failure. */
  turnFailedSeq?: number;
  /** Composer attachment refs on a user turn. */
  attachments?: AttachmentRef[];
  at: number;
  /** tool_call only: when the call really started (wire `startedAt`), not when this surface received it. */
  startedAt?: number;
  /** When the turn was actually written (`ChatMessageEvent.createdAt`), as opposed to `at`. */
  messageAt?: number;
}

/** How one turn ended and where in the transcript (`anchor`: the entry it follows; null: an empty transcript). */
export interface TurnEndMark {
  turnId: string;
  cause: TurnEndCause;
  stoppedBy?: StoppedBy;
  anchor: { seq: number; localId?: string } | null;
}
