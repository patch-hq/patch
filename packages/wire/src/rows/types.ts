import type {
  ChatStatusInfo,
  ChatVoiceHandoffEvent,
  SnoozeRecord,
  StoppedBy,
  TurnEndCause,
} from '../index.js';
import type { Entry } from './entry.js';

export type RowKey = string;

/** Where the voice hand-off a message row is stands (spec/14 § Main chat panel — Hand-off rows). */
export type VoiceHandoffView = Omit<ChatVoiceHandoffEvent, 'type' | 'chatId' | 'branchId'>;

/** A call and the result it came back with, once it has. */
export interface ToolCall {
  call: Entry;
  result?: Entry;
}

interface RowBase {
  /** Names this row for as long as it exists; a row that grows or changes kind keeps it. */
  key: RowKey;
  /** The rank of the row's first entry. */
  rank: number;
  /** The attempt of a re-sent turn the row belongs to. */
  attempt?: number;
}

/** Any single entry that is not a tool call: a message, a notice, a permission card, an artifact. */
export interface EntryRow extends RowBase {
  kind: 'entry';
  entry: Entry;
  /** Where the voice hand-off this message is stands. */
  handoff?: VoiceHandoffView;
  /** Consecutive "host was offline" lines for one host, drawn as one: `entry` is the last. */
  span?: { first: Entry; last: Entry };
}

/** One call with its result: a lone call, or a call that owns its row (a file card, a plan). */
export interface ToolRow extends RowBase {
  kind: 'tool';
  call: Entry;
  result?: Entry;
}

/** A run of more than one groupable call, folded into one row. */
export interface ToolRunRow extends RowBase {
  kind: 'toolRun';
  calls: readonly ToolCall[];
}

/** The same message sent to several chats, as one card naming them all. */
export interface SentToRow extends RowBase {
  kind: 'sentTo';
  call: Entry;
  result?: Entry;
  targets: readonly { chatId: string; failed: boolean }[];
}

/** Where a snooze began: a permanent divider, not a message. */
export interface SnoozeRow extends RowBase {
  kind: 'snooze';
  record: SnoozeRecord;
}

/** Where a turn ended by a person's act: "Stopped". */
export interface TurnEndRow extends RowBase {
  kind: 'turnEnd';
  turnId: string;
  cause: TurnEndCause;
  stoppedBy?: StoppedBy;
  text: string;
}

export type Row = EntryRow | ToolRow | ToolRunRow | SentToRow | SnoozeRow | TurnEndRow;

/** What a chat's row knows that the log does not say. Supplied afresh with every batch. */
export interface ChatFacts {
  /** `lastUpdated` of the newest `chat.state` applied: an older one is a replay, not news. */
  lastUpdated: number;
  chatStatus?: ChatStatusInfo | undefined;
  /** The host is re-running a turn it had marked failed. */
  turnRetrying?: boolean | undefined;
  snoozeRecords?: readonly SnoozeRecord[] | undefined;
  /** The track the main transcript draws; a side branch's own question is not in it. */
  activeBranchId?: string | undefined;
}

/** How a turn ended, and the key of the entry it follows (null: an empty transcript). */
export interface TurnEnd {
  turnId: string;
  cause: TurnEndCause;
  stoppedBy?: StoppedBy;
  anchor: string | null;
}
