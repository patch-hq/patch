import type {
  ChatStatusInfo,
  ChatVoiceHandoffEvent,
  SnoozePart,
  SnoozeRecord,
  StoppedBy,
  TurnEndCause,
} from '../index.js';
import type { Entry, HeldEntry } from './entry.js';

export type RowKey = string;

/** Where the voice hand-off a message row is stands (spec/14 § Main chat panel — Hand-off rows). */
export type VoiceHandoffView = Omit<ChatVoiceHandoffEvent, 'type' | 'chatId' | 'branchId'>;

/** A call and the result it came back with, once it has. */
export interface ToolCall<E extends Entry = Entry> {
  call: E;
  result?: E;
}

interface RowBase {
  /** Names this row for as long as it exists; a row that grows or changes kind keeps it. */
  key: RowKey;
  /** The rank of the row's first entry. */
  rank: number;
  /** The attempt of a re-sent turn the row belongs to. */
  attempt?: number;
}

/** Any single entry that is neither a tool call nor a line: a message, a permission card, an artifact. */
export interface EntryRow<E extends HeldEntry = HeldEntry> extends RowBase {
  kind: 'entry';
  entry: E;
  /** Where the voice hand-off this message is stands. */
  handoff?: VoiceHandoffView;
  /** A message not from the person: the notes that arrived with it, drawn inside its row rather than above it. */
  notes?: readonly E[];
}

/** A run of consecutive transcript lines, drawn as one group. */
export interface LinesRow<E extends Entry = Entry> extends RowBase {
  kind: 'lines';
  entries: readonly E[];
}

/** One call with its result: a lone call, or a call that owns its row (a file card, a plan). */
export interface ToolRow<E extends Entry = Entry> extends RowBase {
  kind: 'tool';
  call: E;
  result?: E;
}

/** A run of more than one groupable call, folded into one row. */
export interface ToolRunRow<E extends Entry = Entry> extends RowBase {
  kind: 'toolRun';
  calls: readonly ToolCall<E>[];
}

/** The same message sent to several chats, as one card naming them all. */
export interface SentToRow<E extends Entry = Entry> extends RowBase {
  kind: 'sentTo';
  call: E;
  result?: E;
  targets: readonly { chatId: string; failed: boolean }[];
}

/** Where a snooze began or where the chat came back from it: a permanent divider, not a message. */
export interface SnoozeRow extends RowBase {
  kind: 'snooze';
  record: SnoozeRecord;
  part: SnoozePart;
  text: string;
}

/** Where a turn ended by a person's act: "Stopped". */
export interface TurnEndRow extends RowBase {
  kind: 'turnEnd';
  turnId: string;
  cause: TurnEndCause;
  stoppedBy?: StoppedBy;
  text: string;
}

export type Row<E extends HeldEntry = HeldEntry> =
  | EntryRow<E>
  | LinesRow<E & Entry>
  | ToolRow<E & Entry>
  | ToolRunRow<E & Entry>
  | SentToRow<E & Entry>
  | SnoozeRow
  | TurnEndRow;

/** What a chat's row knows that the log does not say. Supplied afresh with every batch. */
export interface ChatFacts {
  /** `lastUpdated` of the newest `chat.state` applied: an older one is a replay, not news. */
  lastUpdated: number;
  chatStatus?: ChatStatusInfo | undefined;
  snoozeRecords?: readonly SnoozeRecord[] | undefined;
  /** The track the main transcript draws; a request names its branch only when it is off this one (a side branch's own question is not in the transcript). */
  activeBranchId?: string | undefined;
}

/** How a turn ended, and the key of the entry it follows (null: an empty transcript). */
export interface TurnEnd {
  turnId: string;
  cause: TurnEndCause;
  stoppedBy?: StoppedBy;
  anchor: string | null;
}
