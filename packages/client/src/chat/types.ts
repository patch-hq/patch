import type { ChatRunningEvent } from '@patch/wire';
import type { FlatEntry } from '@patch/wire/rows';

/** A file an outgoing turn carries, as the local copy on this device. */
export interface LocalAttachment {
  name: string;
  /** The local copy; absent for a file with nothing to preview. */
  uri?: string;
  mimeType?: string;
  kind: 'image' | 'file';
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

/** What a chat has running, whole, as `chat.running` last said. */
export interface RunningChat {
  items: ChatRunningEvent['items'];
  problems?: ChatRunningEvent['problems'];
}

/** An entry of a chat's flat timeline: the shared facts, plus what only this device knows of a send. */
export type ChatEventEntry = FlatEntry & {
  /** `advise` outcomes for this sent message; client-local, never on the wire. */
  hookAdvise?: { hookId: string; hookName: string; analysis?: string }[];
  /** Local copies of the files the turn was sent with, so it shows before any upload lands. */
  localAttachments?: LocalAttachment[];
  /** A pre-send hook check is running: the turn is stored but not yet sent. */
  held?: boolean;
};
