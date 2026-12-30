// The shapes the dispatcher takes and gives back.

import type { Logger } from 'pino';
import type {
  ChatInputEvent,
  ChatSpawnRequestEvent,
  ChatStatusInfo,
  JobExecRequestEvent,
} from '@patch/wire';
import type { HostLink } from '../host-link.js';
import type { PromptText } from '../prompt-text.js';
import type { HostOutageInfo } from './host-outage.js';
import type { JobLogs } from './logs.js';
import type { RunTrigger } from './outcomes.js';
import type { JobAction, JobsInterface } from './types.js';

export interface DispatchResult {
  /**
   * `queued`: behind the job's limit (or its run window), or for a chat its host has yet to make; it goes when a slot frees or the chat exists, and is never refused.
   * `rejected`: the fire cannot be addressed at all, so nothing was kept and there is no event.
   * `gating`: the job's gate command is running, and decides whether the fire goes on.
   */
  status: 'sent' | 'buffered' | 'queued' | 'rejected' | 'gating';
  /** The fire's own id, not the chat it lands in. */
  id: string;
  /** Absent on `rejected`. */
  event?: ChatSpawnRequestEvent | ChatInputEvent | JobExecRequestEvent;
}

/** A job's fires in flight and queued, for `GET /api/jobs/:id`. */
export interface JobConcurrencyCounts {
  inFlight: number;
  queued: number;
}

/** What a person is told of a fire in flight or waiting: when it started or queued, where it goes and what it is. */
interface JobQueueEntry {
  /** The chat it landed in or will land in. */
  chatId: string;
  trigger: RunTrigger;
  actionType: JobAction['type'];
  hostId: string | null;
  folder?: string;
}

/** A fire this job has in flight, taken from the slot it holds. */
export type JobQueueInFlightEntry = JobQueueEntry & { localId: string; startedAt: number };

/** A fire parked behind the job's limit, in the order it will be released. */
export type JobQueueWaitingEntry = JobQueueEntry & { fireId: string; queuedAt: number };

/** What a job is running and what waits behind it, for `GET /api/jobs/:id/queue`. */
export interface JobQueueView {
  inFlight: JobQueueInFlightEntry[];
  /** The first waiting fires only; `queuedTotal` is how many wait. */
  queued: JobQueueWaitingEntry[];
  queuedTotal: number;
}

export interface ChatStatusFeed {
  /** Each change of a chat's status, as the server decided it. */
  onStatus(listener: (event: { chatId: string; chatStatus?: ChatStatusInfo }) => void): () => void;
  /** A host's chat facts are in: every status they changed has been told. */
  onHostSynced(listener: (hostId: string) => void): () => void;
  /** The status the server holds now; undefined for a chat it does not hold. */
  status(chatId: string): ChatStatusInfo | undefined;
  /** A spawn has been sent: the chat is for this job, and with a first turn it reads running until the host shows it. */
  expectSpawn(chatId: string, spawn: { jobId: string; owesFirstTurn: boolean }): void;
  jobOf(chatId: string): string | null;
}

export interface DispatcherOptions {
  dataDir: string;
  /** Called once per host outage, when the first fire waiting on that host is more than `lateAfterMs` late. */
  onLate?: (info: HostOutageInfo) => void;
  /** Called once when an outage `onLate` announced has no late fire left waiting. */
  onHostBack?: (hostId: string | null) => void;
  lateAfterMs?: number;
  /** The account's time zone, in which a late fire's due time is told. Throws while none is set. */
  timeZone: () => string;
  hostLink: HostLink;
  logger: Logger;
  logs: JobLogs;
  /** Tests inject a deterministic id. */
  idGenerator?: () => string;
  /** Fires kept per job for an away host; past it the oldest goes. */
  pendingCapPerJob?: number;
  /**
   * Settles what the roster answers for these chats: after it resolves, a chat it holds is answered from its row.
   * Resolves to the next seq of each chat's record, which outlives its row and its host's copy.
   */
  chatsReady?: (chatIds: readonly string[]) => Promise<ReadonlyMap<string, number>>;
  /** Does the roster know the chat? Absent: never, so a first fire spawns. */
  chatExists?: (chatId: string) => boolean;
  /** Which host a `message` action's chat lives on; null when the roster has never seen it. */
  chatHost?: (chatId: string) => string | null;
  /** The model a chat runs on now, null when unknown; a `continue` fire switches the chat to its job's model. */
  chatModel?: (chatId: string) => string | null;
  /** The model a chat runs on when its action names none; sent explicitly on every fire. Absent: the host chooses. */
  defaultModel?: () => string | undefined;
  /** The account-wide autonomy prompt, read per fire. Absent: the catalogue's `job.autonomy`. */
  autonomyPrompt?: () => string;
  /** The catalogue text the dispatcher writes itself (the "ran late" lines), edits applied. */
  promptText?: PromptText;
  /** How long the host has to answer before the fire is a dispatch-error (tests). */
  ackTimeoutMs?: number;
  /** What the person calls a host, for the reasons they read. Absent (tests): its id. */
  hostName?: (hostId: string) => string;
  /** Fires one host may have outstanding at once when releasing a backlog (default 3). */
  maxUnackedPerHost?: number;
  nowMs?: () => number;
  /** The server's own chat statuses: they release slots, and say whether a chat has finished. Absent: no chat is known. */
  chatStatus?: ChatStatusFeed;
  /** Ties a connected app's item to the chat a fire is for. */
  tieItem?: (item: { app: string; id: string; title: string }, chatId: string) => void;
  /** The jobs a settled fire may retire (one-offs), start (followers) or find (run windows). */
  jobs?: Pick<JobsInterface, 'expireOneOff' | 'get' | 'list' | 'onChange' | 'disable'>;
}
