import type { ChatSend } from '../chat-send.js';
import type { AccessCard } from '../access/card.js';
import type { Level, LevelOffer } from '../access/group.js';
import type { PermissionLine } from '../access/line.js';
import type { DecisionAnswer } from '../decisions.js';
import type { Panel } from '../line.js';
import type { SensitiveCard } from '../sensitive/card.js';
import type {
  ArtifactTabRef,
  AttachmentRef,
  QueueDelivery,
  SystemLine,
  TurnFailure,
} from '../index.js';

/** One run of a turn (spec/12); `seq` is the user `chat.message` it was persisted under. */
export interface TurnAttempt {
  seq: number;
  /** A retry asked for but not yet echoed by the host; its seq is past every real one. */
  pending?: true;
  /** The id the pending retry is sent under, which a second press sends again. */
  localId?: string;
  /** Set only on an attempt that ended in failure. */
  failure?: TurnFailure;
}

export type PermissionEnd = 'expired' | 'withdrawn';

/**
 * One thing the chat's log says happened, as every surface draws it. Holds only
 * facts the server also knows: anything a surface knows alone (a send still
 * uploading, a hook's advice) lives with the surface and joins by `localId`.
 */
export interface Entry {
  /** Identity of this entry for as long as it exists; never reused, never positional. */
  key: string;
  /** The log's own number for it. */
  seq: number;
  /** Where it sits: `seq`, except an error raised outside any chat, which sits after what was held when it came. */
  rank: number;
  /** Which attempt of a re-sent turn it belongs to; absent when the turn ran once. */
  attempt?: number;
  /** Carries a provider id, so an edit or side thread can fork here. */
  branchable?: boolean;
  kind: 'message' | 'tool_call' | 'tool_result' | 'permission' | 'artifact' | 'error' | 'line';
  role?: 'user' | 'assistant' | 'system';
  content?: string;
  /** Machine-readable half of an `error` entry; `content` is the human half. */
  errorCode?: string;
  /** What a `line` entry says, or what a user turn Patch started itself is (a trigger). */
  line?: SystemLine;
  /** The chat that sent this message and what it said, when another chat did. */
  from?: ChatSend;
  /** The Pad, view or MCP app that wrote this message, when one did. */
  panel?: Panel;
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
  /** The description is the agent's own words. */
  permissionAgentWords?: true;
  /** `toolArgs.changes` is the change to files the agent's program reported. */
  permissionFileChanges?: true;
  /** A sensitive action's card, drawn in place of the tool's arguments. */
  permissionSensitive?: SensitiveCard;
  /** A request for agent access: its card, and the wider levels it offered. */
  permissionAccess?: AccessCard;
  permissionLevels?: LevelOffer[];
  permissionResolved?: 'approve' | 'deny';
  /** The wider level it was allowed at, when it was. */
  permissionLevel?: Level;
  /** When it was settled, ms epoch. */
  permissionAt?: number;
  /** The person's own words on a deny. */
  permissionReason?: string;
  /** With `permissionEnded: 'withdrawn'`: the turn was stopped, or the process that asked ended. */
  permissionCause?: 'stopped' | 'ended';
  /** What the agent was sent when the request was answered after its call had gone or the host ran it. */
  permissionLine?: PermissionLine & { body: string };
  /** Approved by the user, then resolved as a deny by an interrupt before it landed. */
  permissionCancelled?: boolean;
  /** Nobody answered: its time ran out, or it went away with what asked. Absent from a record too old to say. */
  permissionEnded?: PermissionEnd;
  permissionAnswers?: Record<string, string>;
  /** When the host resolves the request itself, and the window it was given. */
  permissionExpiry?: { at: number; windowMs: number; paused?: boolean };
  artifactId?: string;
  artifactTitle?: string;
  artifactUrl?: string;
  artifactRef?: ArtifactTabRef;
  artifactPath?: string;
  /** Set only while the turn is queued: the sender's idempotency key. */
  localId?: string;
  /** The decision card this unsettled message answers; gone once the host's own turn lands. */
  answers?: DecisionAnswer;
  /** This unsettled message is a restricted run's own words, and is so when it is sent again. */
  restricted?: true;
  /** The chat refused this turn by name (`chat.error.rejectedLocalId`): it is not sent, and this is why. */
  refused?: { code: string; message: string };
  /** A request the call's voice agent handed to the chat's agent. */
  voiceHandoff?: boolean;
  branchSendBack?: { fromBranchId: string; fromBranchName: string | null };
  /** Words said in a call, transcribed. */
  voice?: boolean;
  /** A voice reply's words not yet said, or never said after the user cut in. */
  unspoken?: string;
  /** An assistant message still streaming in. */
  streaming?: boolean;
  /** A voice note this surface is still transcribing. */
  transcribing?: boolean;
  /** Parked behind a running turn. */
  queued?: boolean;
  queuedOwnTurn?: boolean;
  delivery?: QueueDelivery;
  /** Reached the agent at a tool boundary of the running turn. */
  midTurn?: boolean;
  /** On a user message: delivered and started, then failed. On an `error` row: the failure that row draws, after the turn's last output. */
  turnFailure?: TurnFailure;
  /** On a turn-failure `error` row: the seq of the user message whose turn failed. */
  turnSeq?: number;
  /** Every attempt this turn has run as, oldest first; absent when run once. */
  attempts?: TurnAttempt[];
  /** A re-sent turn that has replies or a failure from an earlier attempt to page to. */
  pageable?: boolean;
  attachments?: AttachmentRef[];
  /** When the turn was actually written (`ChatMessageEvent.createdAt`). */
  messageAt?: number;
}

/** A turn this surface sent that the log has not written yet: it has no number, only the sender's `localId`. */
export type LocalEntry = Omit<Entry, 'seq' | 'rank'> & {
  localId: string;
  seq?: undefined;
  rank?: undefined;
};

/** Anything the rows hold under a key. */
export type HeldEntry = Entry | LocalEntry;

export const isLogged = <E extends { seq?: number }>(e: E): e is E & { seq: number } =>
  e.seq !== undefined;

export const isTurnStart = (e: Pick<Entry, 'kind' | 'role' | 'midTurn' | 'queued'>): boolean =>
  e.kind === 'message' && e.role === 'user' && e.midTurn !== true && e.queued !== true;
