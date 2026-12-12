// Action dispatcher.
//
// Given a fired job + filter-passed payload:
//   1. Mustache-substitute the action's prompt template (if any).
//   2. Build a `chat.spawn_request` (action.type === 'spawn') or
//      `chat.input` (action.type === 'message') wire event.
//   3. If the job is at its concurrency limit → queue the fire
//      (spec/08 ## Concurrency) and stop here.
//   4. If the ACTION'S OWN HOST is online → send via host-link.
//      If offline → buffer to `<dataDir>/pending/<jobId>-<ulid>.jsonl`.
//   5. On host online transition → flush per-job in order, max 100 per
//      job (drop-oldest with WARN).
//   6. Write the run entry from the OUTCOME THAT HOST REPORTS BACK — never at
//      dispatch time (spec/08 ## Execution model step 6).
//
// TWO QUEUES, deliberately opposite (spec/08 ## Concurrency, spec/12):
//   - `pending/` is per HOST: the host can't be reached. Full → drop the
//     OLDEST, because the stalest undelivered work is the least worth keeping.
//   - `queued/` is per JOB: the job asked to run its fires N at a time.
//     Unbounded — a fire waits, it is never refused — because here the oldest
//     work is exactly what the FIFO promise is about. Depth is a signal to
//     look at, not a limit to enforce.
// The gate sits on SENDING, not on `dispatch()`, so a reconnect flushing a
// host's backlog is limited too — otherwise the limit would hold all day and
// then dump thirty fires the moment the host came back.
//
// Run outcomes (spec/08 ## Execution model step 6 + ## Logs):
//   "The server writes the run to runs.jsonl (success or failure), filling the
//    chatId and the outcome from the events that host emits back through it —
//    `chat.spawned` for a fire that landed, the host's own error
//    (`folder_not_found` and the like) for one that did not."
//   "`dispatch-error` covers both ends of the hand-off — the server could not
//    reach the host, or the host took it and refused it (a folder it does not
//    have, a backend with no credential) — and the entry names the host and
//    carries its error text, since a job that silently does nothing on one
//    host is the failure this log exists to catch."
// So a fire is NOT `ok` until the host says so, and a fire that never landed
// carries no chatId (a dead "open chat" link is exactly the silent failure the
// log exists to catch). A host that answers nothing at all inside the ack
// window is a dispatch-error naming it — never a silent success.
//
// Wire-level details:
//   - spawn → `chat.spawn_request { folder, prompt?, chatId, localId }`.
//     We allocate a server-side ULID for chatId, mirroring what
//     POST /api/chats does. localId is set to a per-fire ULID so the
//     host's spawn-dedupe accepts it.
//   - message → `chat.input { chatId, message, localId }`.
//
// NO FALLBACKS:
//   - Buffer overflow → drop OLDEST, log WARN, continue (the spec
//     explicitly chooses this — see spec/12 ## Cron while host offline).
//   - Mustache reference to a missing payload key → empty string (this is
//     mustache's standard behaviour). Logged at debug.

import { parsePersisted } from '../persisted-json.js';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import Mustache from 'mustache';
import { monotonicFactory } from 'ulid';
import type { Logger } from 'pino';
import type {
  ChatInputEvent,
  ChatSpawnRequestEvent,
  JobExecRequestEvent,
  JobExecResultEvent,
  WireEvent,
} from '@patch/wire';
import { spokenClock, type ChatInputSource } from '@patch/wire';
import {
  ensureChatId,
  ensureChatKeySlug,
  GATE_DEFAULT_TIMEOUT_MS,
  gateVerdict,
  inRunWindow,
  jobAutonomyPrompt,
  parseScriptChatId,
  SCRIPT_ACTION_DEFAULT_TIMEOUT_MS,
  scriptVerdictLine,
} from '@patch/wire/jobs';
import type { JobGate, JobTrigger } from '@patch/wire/jobs';
import type { HostLink } from '../host-link.js';
import { digestPayload, type JobLogs, type RunLogEntry } from './logs.js';
import { evaluateFilter, filterContext } from './filter.js';
import { jobFires, type Job, type JobAction, type JobsInterface } from './types.js';
import { turnPhase, type TurnPhase } from '../chat-status.js';
import { defaultPromptText, type PromptText } from '../prompt-text.js';

// Escaping is off for every render here, passed PER RENDER: nothing rendered is
// HTML (a prompt is a user turn in a chat, a key is a chat-key slug). Assigning
// `Mustache.escape` on the shared module would silently change escaping for any
// other consumer of `mustache` in the server.
const NO_ESCAPE = { escape: (s: string): string => s };

const DEFAULT_PENDING_CAP_PER_JOB = 100;
/**
 * How long a slot may be held by a chat that never reports itself finished
 * before the server takes the slot back. Generous on purpose: these fires are
 * real builds, and this bound exists to stop a dead chat wedging the queue
 * forever, not to police how long a chat may take.
 */
const DEFAULT_SLOT_TIMEOUT_MS = 4 * 60 * 60 * 1000;
/** Chat activities that mean the chat is doing something (spec/04 ## Activity). */
const WORKING_PHASES = new Set<TurnPhase>(['running', 'permission']);
const DISPATCH_SURFACE_ID = 'jobs-dispatcher';
/**
 * How long the server waits for the host's own answer (`chat.spawned` /
 * `chat.input_ack` / `chat.error`) before recording the fire as a
 * dispatch-error naming that host. The host answers before it starts the
 * turn (it acks at accept time and spawns before the first token), so this is
 * an "is anyone home" bound, not a turn-duration one.
 */
const DEFAULT_ACK_TIMEOUT_MS = 20_000;
/**
 * How many times a fire the host never answered is sent again before it is
 * recorded as a dispatch-error. A host that was frozen, or reconnecting, when
 * the fire went out has not refused it; the first silence is not a verdict.
 */
const DEFAULT_ACK_RETRIES = 2;
/** How long a fire the host did not answer waits before it is sent again. */
const DEFAULT_ACK_RETRY_DELAY_MS = 5_000;
/**
 * How many fires one host may have sent and not yet answered. A backlog
 * released into a host that has just come back (it has been down all night and
 * is catching up on everything at once) goes out this many at a time, each
 * answer releasing the next, instead of all at once into a host that cannot
 * answer them inside the ack window.
 */
const DEFAULT_MAX_UNACKED_PER_HOST = 3;
/** How often fires held by a run window are checked against the clock. */
const HELD_CHECK_MS = 60_000;
/** The host's stand-in chatId for a spawn that failed before a chat existed. */
const PENDING_SPAWN_PLACEHOLDER = 'pending-spawn';

export interface DispatchResult {
  /**
   * `queued` — held behind the job's concurrency limit, will dispatch when a
   * slot frees. The queue is unbounded (spec/08 ## Concurrency): a fire
   * waits, it is never refused.
   *
   * `rejected` — the fire could not be ADDRESSED at all, so there was never a
   * host to send it to. Today that is only a keyed `ensure` whose key rendered
   * empty (spec/08 ## Action). Distinct from `queued`: nothing is retained and
   * nothing will happen later. Carries no event.
   *
   * `gating` — the job has a gate (spec/08 § Gate) and its command is running.
   * The fire has not been addressed yet and may never be: the gate decides. Its
   * own outcome lands on the job's runs when the command answers, which is why
   * this is not `sent` — nothing has been sent.
   */
  status: 'sent' | 'buffered' | 'queued' | 'rejected' | 'gating';
  /**
   * The fire's own id, on every outcome — NOT the chat it lands in. A spawn
   * generates the fireId first and the chatId second, so the two are adjacent
   * and easy to mistake for each other.
   */
  id: string;
  /** Absent on `rejected` — no fire was ever built. */
  event?: ChatSpawnRequestEvent | ChatInputEvent | JobExecRequestEvent;
}

/** The concurrency gate's view of one job, for `GET /api/jobs/:id`. */
export interface JobConcurrencyCounts {
  inFlight: number;
  queued: number;
}

/** One fire this job has in flight, taken from the slot it holds. */
export interface JobQueueInFlightEntry {
  chatId: string;
  localId: string;
  /** When the slot was taken, i.e. when this fire went out. */
  startedAt: number;
  trigger: RunTrigger;
  actionType: JobAction['type'];
  hostId: string | null;
  folder?: string;
}

/** One fire parked behind the job's limit, in the order it will be released. */
export interface JobQueueWaitingEntry {
  fireId: string;
  queuedAt: number;
  /** The chat this fire will land in once it is released. */
  chatId: string;
  trigger: RunTrigger;
  actionType: JobAction['type'];
  hostId: string | null;
  folder?: string;
}

/**
 * The gate's queue for one job, for `GET /api/jobs/:id/queue`: what it is
 * running now and what is waiting behind it. `counts` is the same state
 * counted rather than listed.
 */
export interface JobQueueView {
  /**
   * The limit the gate is holding this job to, or null when it has not seen
   * one — a job with no limit never queues anything.
   */
  concurrency: number | null;
  inFlight: JobQueueInFlightEntry[];
  queued: JobQueueWaitingEntry[];
}

/** Which trigger fired this dispatch — carried onto the run entry. */
export type RunTrigger = RunLogEntry['trigger'];

/** A host whose buffered fires have waited past `lateAfterMs`: one outage, however many fires pile up behind it. */
export interface HostOutageInfo {
  /** The host the fires are waiting for. */
  hostId: string | null;
  /** The jobs with a fire waiting, each named once. */
  jobNames: string[];
  /** When the oldest waiting fire was due (ms epoch). */
  dueAt: number;
  /** `dueAt` told in the account's zone, zone named ("03:00 GMT"). */
  due: string;
}

/** A buffered fire counts as late — alerted, and labelled when it runs — past this. */
const DEFAULT_LATE_AFTER_MS = 10 * 60_000;

export interface DispatcherOptions {
  dataDir: string;
  /**
   * Called once per host outage, when the first fire waiting on that host is
   * more than `lateAfterMs` late (spec/12 § Cron fires while a host is down).
   * Without it a fire for a sleeping host sits unseen until the host wakes.
   */
  onLate?: (info: HostOutageInfo) => void;
  /** Called once when an outage `onLate` announced has no late fire left waiting. */
  onHostBack?: (hostId: string | null) => void;
  lateAfterMs?: number;
  /** The account's time zone (`SharedSettings.timezone`), in which a late fire's due time is told. Throws while none is set. */
  timeZone: () => string;
  hostLink: HostLink;
  logger: Logger;
  /** Run log — the dispatcher owns the run entry for every fire it takes. */
  logs: JobLogs;
  /** Tests inject a deterministic id. */
  idGenerator?: () => string;
  pendingCapPerJob?: number;
  /**
   * Does a chat with this id already exist on the server (per the ChatRegistry
   * mirror)? Used by the `ensure` (upsert) action to decide spawn-vs-message.
   * Defaults to "never exists" — callers without a registry get spawn-only
   * behaviour, which is safe for the first fire.
   */
  chatExists?: (chatId: string) => boolean;
  /**
   * Which host a `message` action's target chat lives on (ChatRegistry mirror).
   * A chat's host decides whether that fire can land right now or has to wait
   * in that host's pending queue — "whichever host happens to be attached" is
   * the exact substitution host addressing exists to prevent. Null when the
   * registry has never seen the chat.
   */
  chatHost?: (chatId: string) => string | null;
  /**
   * The model a chat is running on right now (ChatRegistry mirror), null when
   * unknown. A `continue` fire into an existing chat compares it with the
   * job's stored model and switches the chat when they differ (spec/08 ##
   * Action). Defaults to "unknown".
   */
  chatModel?: (chatId: string) => string | null;
  /**
   * Has this host re-announced its chats since the server started
   * (ChatRegistry.hasSynced)? Until it has, `chatExists` answering false for a
   * chat on it means "not known yet", not "missing": the mirror is in memory
   * and starts empty. An `ensure` fire for such a chat waits for the host to
   * report rather than spawning its durable chat a second time. Defaults to
   * "reported" — callers without a registry keep the old behaviour.
   */
  hostReported?: (hostId: string) => boolean;
  /**
   * Does this host take a script or gate fire's trigger event
   * (`job.exec_request.payload`, host.info `scriptPayload`)? An older host's
   * strict schema would refuse the whole request over the field, so it is
   * sent only where declared. Defaults to "no".
   */
  hostTakesPayload?: (hostId: string) => boolean;
  /**
   * The model a job's chat runs on when the job's action names none — the
   * account's `defaultModel` (spec/08 § Action).
   *
   * Sent EXPLICITLY on every fire, for the same reason the permission mode is:
   * omitting the field leaves the model to be resolved on the host. It used
   * to resolve through the host's `lastUsedModel` — whatever model the last chat
   * on that host happened to use — which made every unattended job's model a
   * side effect of the last human choice at that keyboard, drifting silently
   * across deploys and purchases.
   *
   * Absent (a test with no settings store) leaves the field off and restores
   * the host-resolved behaviour, so nothing here depends on a server default.
   */
  defaultModel?: () => string | undefined;
  /**
   * The account-wide autonomy prompt (spec/08 § Autonomy prompt) — what a
   * fire is prefaced with unless its job carries its own override. Read per
   * fire, so an edit in Settings reaches the next fire. Absent (a test with
   * no settings store) uses the catalogue's `job.autonomy` default.
   */
  autonomyPrompt?: () => string;
  /** The catalogue text the dispatcher writes itself (the "ran late" lines), edits applied. */
  promptText?: PromptText;
  /** Ack window override (tests). */
  ackTimeoutMs?: number;
  /** Resends of an unanswered fire before it is a dispatch-error (default 2). */
  ackRetries?: number;
  /** Wait before an unanswered fire is resent (tests). */
  ackRetryDelayMs?: number;
  /** Fires one host may have outstanding at once when releasing a backlog (default 3). */
  maxUnackedPerHost?: number;
  nowMs?: () => number;
  /** Held-slot timeout override (tests). */
  slotTimeoutMs?: number;
  /**
   * What a chat is currently doing, per the ChatRegistry mirror; null when the
   * mirror has never heard of it. Used ONLY to reconcile slots that outlived a
   * server restart: a chat still working keeps its slot, anything else gives it
   * back. Defaults to "unknown", which frees the slot — a restart must not
   * wedge a job's queue on a chat nobody can vouch for.
   */
  chatPhase?: (chatId: string) => TurnPhase | null;
  /**
   * Records a `spawn` fire's chatId against its jobId (spec/08 § Action,
   * spec/14 § Sidebar — the Automations group). Only `spawn` actions are
   * recorded: `ensure`/`message` deliver into a chat the user already owns
   * or is meant to find and follow, not a fire-and-forget background one.
   */
  chatLinks?: {
    record: (chatId: string, jobId: string) => void;
    /** Read back, so a chat that fails later can be attributed to its job. */
    get: (chatId: string) => string | null;
    /** Every linked chat id — lets a `shareKey` fire find another job's chat. */
    chatIds?: () => string[];
  };
  /**
   * The jobs this dispatcher may retire (spec/08 § One-off jobs). A one-off
   * job expires the first time one of its fires settles `ok`, and that moment
   * is known only here — `writeRun` is where the host's own outcome lands, and
   * a fire is not `ok` until the host says so.
   *
   * A narrow view of the store rather than the store itself, injected like
   * every other collaborator above. Asking the STORE whether the job is still
   * live (rather than carrying `oneOff` on the in-flight fire) is what makes a
   * second settle a genuine no-op: the stamp lives in one place instead of in
   * dispatcher memory that would have to be kept in step with it.
   */
  jobs?: Pick<JobsInterface, 'expireOneOff' | 'get' | 'list'>;
}

/**
 * The key a `script` fire is tracked under. The dispatcher's waiters, slots and
 * queue are all keyed on a chat id; a script fire has no chat, so it borrows
 * the shape with its own fire id. Prefixed so it can never collide with a real
 * chat id, and never written to a run entry's `chatId` (spec/08 ## Logs).
 */
function execFireKey(fireId: string): string {
  return `exec-${fireId}`;
}

/** The fire id an `execFireKey` stands for, or null for any other key. */
function fireIdOfExecKey(key: string): string | null {
  return key.startsWith('exec-') ? key.slice('exec-'.length) : null;
}

/**
 * What the server keeps about a `script` fire until its host reports the
 * result, at `<dataDir>/exec-fires/<fireId>.json`. Outlives the wait window and
 * a server restart, so a result that arrives late (a host that was down past
 * the window and reports its command finished, failed or was interrupted) is
 * still recorded against the run it belongs to (spec/08 § Action — `script`).
 */
interface ExecFireRecord {
  fireId: string;
  jobId: string;
  trigger: RunTrigger;
  payloadDigest: string;
  hostId: string | null;
  folder?: string;
  ts: number;
}

/** A script fire record older than this is given up on and removed at startup. */
export const EXEC_FIRE_RECORD_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The key a GATE's command is tracked under. Separate from `execFireKey` so one
 * `job.exec_result` handler can tell the two apart: a `script` ACTION's result
 * settles the fire, a gate's result only decides whether the fire begins.
 */
function gateFireKey(fireId: string): string {
  return `gate-${fireId}`;
}

/**
 * Why a gate's answer was a fault, in the words most likely to fix it.
 *
 * The bare `exit 1` case gets its OWN message and takes precedence over the
 * host's, which is only ever "command exited 1" — true, and useless. This is
 * the mistake a hand-written gate actually makes, and the reader needs to be
 * told that 1 means hold and that a hold has to say why, not that their command
 * exited 1 (`gateVerdict`).
 */
function gateFaultMessage(exitCode: number | null, hostError: string | undefined): string {
  if (exitCode === 1) {
    return 'gate exited 1, which means hold, but printed no reason on stdout — a hold must say why, so this is a fault rather than a quiet week';
  }
  if (hostError !== undefined) return hostError;
  return `gate exited ${exitCode === null ? 'without a code' : String(exitCode)}`;
}

/**
 * What a PASSING gate hands to the fire it let through (spec/08 § Gate).
 *
 * Two different readers, which is why it is two fields. `gateOutput` is both
 * streams, tailed, and it is what the run row shows a human. `gateStdout` is
 * the half the ACTION may read.
 */
interface GatePassed {
  gateOutput: string;
  gateStdout: string;
}

/**
 * The view a fire's templates render against: the trigger envelope, plus what
 * this fire's gate said if it had one.
 *
 * Every trigger wraps its own payload as `{ payload }` before dispatching
 * (`cron.ts`, `webhook/ingress.ts`), which is why prompts say
 * `{{payload.…}}`. A gate's words arrive alongside it, not inside it — the
 * payload is what the world sent, the gate is what this host made of it:
 *
 *   {{gate.stdout}}   everything the gate printed, trimmed
 *   {{gate.verdict}}  its last line — the verdict, by the same convention the
 *                     run row's headline already uses (`scriptVerdictLine`)
 *
 * A gate's stdout was, before this, written only on the run row, where nothing
 * but a person ever reads it. But the gate is the half of the job that has
 * already done the looking — which photos landed, which basket crossed its
 * threshold, whether this is the 21:00 audit — so handing it forward is what
 * stops the model paying to discover, expensively, what a shell script
 * established a second ago.
 *
 * STDOUT ONLY, never stderr. The gate contract is that stdout is what the gate
 * MEANT to say and stderr is where its accidents land; a python traceback read
 * as a briefing is how a broken gate becomes a confidently wrong agent.
 *
 * The envelope is always an object, so the type guard is not a fallback for a
 * shape this is legitimately handed — it is there so a hand-built payload
 * cannot throw inside a fire whose gate has already approved it.
 */
/** Most of a webhook event that follows the prompt; a 25 MB body must not become a 25 MB turn. */
const EVENT_PROMPT_CAP = 20_000;

/**
 * Where a job's fire into a chat came from. A chat's subscription or watch delivering a webhook
 * request says who sent it and the line the chat gave, so the chat draws the row from that and
 * not from the message's text (spec/08 § Subscriptions).
 */
function jobSource(job: Job, payload: unknown): Extract<ChatInputSource, { kind: 'job' }> {
  const source = { kind: 'job' as const, jobId: job.id };
  if (job.trigger.type !== 'webhook' || job.ownerChatId === undefined) return source;
  const sender = (payload as { webhook?: { name?: unknown } } | null)?.webhook?.name;
  return typeof sender === 'string' && sender !== ''
    ? { ...source, webhook: { sender, line: job.name } }
    : source;
}

function renderView(payload: unknown, gated: GatePassed | undefined): unknown {
  if (gated === undefined) return payload;
  const stdout = gated.gateStdout.trim();
  const envelope = typeof payload === 'object' && payload !== null ? payload : {};
  return { ...envelope, gate: { stdout, verdict: scriptVerdictLine(stdout) ?? '' } };
}

/**
 * A fire whose gate is running. Held only in memory and only for as long as the
 * command takes: a gate asks about NOW, so a server restart mid-gate correctly
 * loses the question rather than answering it late (the next tick asks again).
 */
interface GatingFire {
  job: Job;
  payload: unknown;
  trigger: RunTrigger;
  ts: number;
  payloadDigest: string;
}

interface PendingEntry {
  /** The job's name when the fire was buffered, for the late alert and label. */
  jobName?: string;
  /** Set once this fire's host outage was announced, so a restart does not announce it again. */
  lateNotified?: boolean;
  /** A passing gate's output, carried onto the run row this fire eventually writes. */
  gateOutput?: string;
  jobId: string;
  fireId: string;
  event: ChatSpawnRequestEvent | ChatInputEvent | JobExecRequestEvent;
  createdAt: number;
  /** Source filename in `<dataDir>/pending/`. */
  filename: string;
  /** The chat + input ids this fire's outcome will be reported against. */
  chatId: string;
  localId: string;
  /** The trigger that fired it — needed to write the run entry on flush. */
  trigger: RunTrigger;
  payloadDigest: string;
  actionType: JobAction['type'];
  /** The host this fire is queued for (spawn/ensure), else the chat's host. */
  hostId: string | null;
  folder?: string;
  /**
   * The job's limit when the fire was made, if it had one. Carried so a fire
   * that outlives a restart in the host buffer is still gated when the host
   * comes back — otherwise a reconnect after a restart would flush a limited
   * job's whole backlog, which is the stampede the limit exists to stop.
   */
  concurrency?: number;
  /** The job's own slot bound in ms when the fire was made; absent → the dispatcher default. */
  timeoutMs?: number;
  /**
   * The queue this fire is limited within, when that is narrower than the job:
   * `queueing: { mode: 'queue', key }` gives each subject its own limit, named
   * `<jobId>#<slug>`. Absent → the whole job is one scope (its id).
   */
  scope?: string;
  /**
   * An `ensure` fire whose chat its host had not yet reported either way (see
   * `hostReported`). `event` holds the spawn and this the input; which one goes
   * out is decided when the host has reported, at release — never before.
   */
  ensureInput?: ChatInputEvent;
  /** The job's stored model on a `continue` fire — what the chat should run on. */
  model?: string;
  /** How many times the host has already failed to answer this fire. */
  ackAttempt?: number;
  /** Not to be sent again before this time (ms) — the wait after an unanswered attempt. */
  retryAfter?: number;
}

/** The queue a fire or slot counts against: its keyed scope, else the whole job. */
function scopeOf(x: { jobId: string; scope?: string }): string {
  return x.scope ?? x.jobId;
}

/** How long after a fire an idle chat still counts as starting its turn (`followActivity`). */
const APPEND_START_GRACE_MS = 30_000;

/** State of an `append` job's durable chat, per chat id (spec/08 § Queueing). */
interface AppendState {
  generation: number;
  startedAt: number;
  lastFireAt: number;
  count: number;
}

/**
 * A fire waiting for a concurrency slot. Same shape as a pending entry plus
 * the limit that was in force when it queued, which is what reseeds the
 * in-memory limit after a restart (the job store is not wired into the
 * dispatcher, and a queue that forgot its own limit would drain all at once).
 */
interface QueuedEntry extends PendingEntry {
  concurrency: number;
}

/** A fire parked outside its job's run window, as persisted to disk. */
interface HeldFire {
  fireId: string;
  jobId: string;
  payload: unknown;
  trigger: RunTrigger;
  heldAt: number;
}

/** A concurrency slot held by one in-flight fire, as persisted to disk. */
interface HeldSlotRecord {
  jobId: string;
  chatId: string;
  localId: string;
  acquiredAt: number;
  /** The limit in force when it was taken — reseeds the limit on restart. */
  concurrency: number;
  /** The job's own bound for this slot, ms; absent → the dispatcher default. */
  timeoutMs?: number;
  /** The keyed scope it counts against; absent → the job (see `PendingEntry.scope`). */
  scope?: string;
  /**
   * The fire's own trigger and action, carried so a slot that times out can
   * write a run entry that says what actually fired rather than guessing.
   */
  trigger: RunTrigger;
  actionType: JobAction['type'];
  hostId: string | null;
  folder?: string;
}

interface HeldSlot extends HeldSlotRecord {
  /** Source filename in `<dataDir>/inflight/`. */
  filename: string;
  timer: NodeJS.Timeout | null;
  /**
   * Read back from disk at startup rather than taken by this process. Only
   * these need reconciling against the chat index — a slot taken here is
   * tracked live by the events that created it.
   */
  restored: boolean;
}

/** One fire waiting for its host to report the outcome. */
interface AwaitedOutcome {
  jobId: string;
  trigger: RunTrigger;
  payloadDigest: string;
  actionType: JobAction['type'];
  chatId: string;
  localId: string;
  /** The host the fire was addressed to — named in the log either way. */
  hostId: string | null;
  folder?: string;
  /** Fire time — the run entry is stamped when it FIRED, not when it settled. */
  ts: number;
  /** A passing gate's output, shown as this run's verdict (spec/08 § Gate). */
  gateOutput?: string;
  /** What to send again if the host never answers; absent when the fire cannot be resent. */
  resend?: PendingEntry;
  timer: NodeJS.Timeout;
}

export class JobDispatcher {
  private readonly pendingDir: string;
  private readonly logger: Logger;
  private readonly hostLink: HostLink;
  private readonly idGenerator: () => string;
  private readonly cap: number;
  private readonly chatExists: (chatId: string) => boolean;
  /**
   * `ensure` chat ids we've already issued a spawn for this process. Guards the
   * race where two fires land before the host's `chat.spawned` round-trips
   * back into the registry: the second fire sees this set and sends `chat.input`
   * instead of a duplicate spawn (the host throws on a re-spawn of the same
   * chatId). The host-link is ordered, so a spawn followed by an input both
   * arrive in order and the input lands in the just-created chat.
   */
  private readonly ensureSpawned = new Set<string>();
  /**
   * The last `chat.input` an `ensure` fire delivered, per chat — kept so a
   * `claude_session_missing` can be retried without the caller's payload.
   *
   * An `ensure` chat is durable and long-lived, so its Claude session can be
   * gone (a host restart, a pruned transcript, a run the spend limit killed)
   * while the chat itself still holds turns. The host then REFUSES the fire
   * rather than silently resuming into a fresh, contextless session — correct,
   * and documented in chatRunner's pre-flight. But that refusal also marks the
   * chat `errored`, and the same pre-flight lets the NEXT turn start fresh
   * (`wasClearedForRecovery`). A person gets that next turn by typing again. A
   * job has nobody to type: the fire was logged `chat-error` and the work was
   * dropped on the floor, which is how 20 Todoist tasks sat untouched for days
   * with no error anywhere their owner would look.
   */
  private readonly lastEnsureEntry = new Map<string, PendingEntry>();

  /** The newest run row of `jobId` that landed a fire in `chatId`, while the log's tail still holds it. */
  private fireRowFor(jobId: string, chatId: string): RunLogEntry | null {
    try {
      return (
        this.logs
          .readRuns(jobId, 50)
          .find((r) => r.action?.chatId === chatId && r.status !== 'chat-error') ?? null
      );
    } catch (err) {
      this.logger.warn(
        { jobId, chatId, err },
        'jobs: could not read the run log for a failed chat',
      );
      return null;
    }
  }

  /** Chats already retried once, so a chat that stays broken cannot loop. */
  private readonly sessionRetried = new Set<string>();
  /** Cap on `lastEnsureEntry`, which would otherwise grow with every chat. */
  private static readonly MAX_RETAINED_ENSURE = 500;
  private statusUnsub: (() => void) | null = null;
  private eventUnsub: (() => void) | null = null;
  private readonly logs: JobLogs;
  private readonly chatHost: (chatId: string) => string | null;
  private readonly chatModel: (chatId: string) => string | null;
  private readonly hostReported: (hostId: string) => boolean;
  private readonly hostTakesPayload: (hostId: string) => boolean;
  private readonly ackTimeoutMs: number;
  private readonly ackRetries: number;
  private readonly ackRetryDelayMs: number;
  private readonly maxUnackedPerHost: number;
  private pumpScheduled = false;
  private closed = false;
  private readonly nowMs: () => number;
  /**
   * Fires waiting on their host's answer, keyed by the chatId the fire names.
   * A list per chat because an `ensure`/`message` job can have two fires in
   * flight at once; they settle in order (the host-link is ordered).
   */
  private readonly awaiting = new Map<string, AwaitedOutcome[]>();
  private readonly queuedDir: string;
  private readonly inflightDir: string;
  private readonly slotTimeoutMs: number;
  private readonly chatPhase: (chatId: string) => TurnPhase | null;
  private readonly defaultModel: () => string | undefined;
  private readonly autonomyPrompt: () => string;
  private readonly promptText: PromptText;

  /**
   * The `model` field for a fire's spawn frame: the action's own choice, else
   * the account default, else nothing at all.
   *
   * "Nothing at all" only happens with no settings store wired (tests), and it
   * is the one case left to the host's own default — kept so nothing here has
   * to invent a model id of its own.
   */
  private spawnModelField(actionModel: string | undefined): { model?: string } {
    const model = actionModel ?? this.defaultModel();
    return model === undefined ? {} : { model };
  }
  private readonly chatLinks:
    | {
        record: (chatId: string, jobId: string) => void;
        get: (chatId: string) => string | null;
        chatIds?: () => string[];
      }
    | undefined;
  private readonly jobs: Pick<JobsInterface, 'expireOneOff' | 'get' | 'list'> | undefined;
  private readonly heldDir: string;
  private heldTimer: ReturnType<typeof setInterval> | null = null;
  /**
   * Held slots keyed by the chat whose completion frees them. A list per chat
   * because a `message`/`ensure` job with a limit above 1 can hold several
   * slots on its one chat; each of that chat's work-then-stop cycles frees the
   * oldest.
   */
  private readonly slots = new Map<string, HeldSlot[]>();
  /**
   * Chats seen working since their oldest slot was taken. A chat is reported
   * idle the moment it is spawned, BEFORE its first turn — releasing on that
   * would hand the slot straight back and make the limit a no-op. So a slot is
   * only freed by an idle that follows work.
   */
  private readonly workedSince = new Set<string>();
  /** Fires whose gate is in flight, keyed by `gateFireKey` (spec/08 § Gate). */
  private readonly gating = new Map<string, GatingFire>();
  /** Each SCOPE's limit as of its most recent fire (see `scopeOf`). Absent → no limit. */
  private readonly limits = new Map<string, number>();
  /** Each job's limit as of its most recent fire, for its views. Absent → none. */
  private readonly jobLimits = new Map<string, number>();
  private readonly appendDir: string;
  private readonly execFiresDir: string;
  private readonly onLate: ((info: HostOutageInfo) => void) | undefined;
  private readonly onHostBack: ((hostId: string | null) => void) | undefined;
  /** Hosts whose outage has been announced and not yet closed; null until seeded from the pending files. */
  private outageHosts: Set<string | null> | null = null;
  private readonly lateAfterMs: number;
  private readonly timeZone: () => string;

  constructor(opts: DispatcherOptions) {
    this.pendingDir = join(opts.dataDir, 'pending');
    this.queuedDir = join(opts.dataDir, 'queued');
    this.inflightDir = join(opts.dataDir, 'inflight');
    this.appendDir = join(opts.dataDir, 'append');
    this.execFiresDir = join(opts.dataDir, 'exec-fires');
    this.heldDir = join(opts.dataDir, 'held');
    this.logger = opts.logger;
    this.hostLink = opts.hostLink;
    this.logs = opts.logs;
    // Monotonic: plain ulid()s from the same millisecond sort randomly, and held,
    // queued and buffered fires are replayed in id order within a timestamp.
    this.idGenerator = opts.idGenerator ?? monotonicFactory();
    this.cap = opts.pendingCapPerJob ?? DEFAULT_PENDING_CAP_PER_JOB;
    this.slotTimeoutMs = opts.slotTimeoutMs ?? DEFAULT_SLOT_TIMEOUT_MS;
    this.chatExists = opts.chatExists ?? ((): boolean => false);
    this.chatHost = opts.chatHost ?? ((): string | null => null);
    this.chatModel = opts.chatModel ?? ((): string | null => null);
    this.hostReported = opts.hostReported ?? ((): boolean => true);
    this.hostTakesPayload = opts.hostTakesPayload ?? ((): boolean => false);
    this.chatPhase = opts.chatPhase ?? ((): TurnPhase | null => null);
    this.defaultModel = opts.defaultModel ?? ((): string | undefined => undefined);
    this.promptText = opts.promptText ?? defaultPromptText;
    this.autonomyPrompt = opts.autonomyPrompt ?? ((): string => this.promptText('job.autonomy'));
    this.chatLinks = opts.chatLinks;
    this.jobs = opts.jobs;
    this.ackTimeoutMs = opts.ackTimeoutMs ?? DEFAULT_ACK_TIMEOUT_MS;
    this.ackRetries = opts.ackRetries ?? DEFAULT_ACK_RETRIES;
    this.ackRetryDelayMs = opts.ackRetryDelayMs ?? DEFAULT_ACK_RETRY_DELAY_MS;
    this.maxUnackedPerHost = opts.maxUnackedPerHost ?? DEFAULT_MAX_UNACKED_PER_HOST;
    this.nowMs = opts.nowMs ?? ((): number => Date.now());
    this.onLate = opts.onLate;
    this.onHostBack = opts.onHostBack;
    this.lateAfterMs = opts.lateAfterMs ?? DEFAULT_LATE_AFTER_MS;
    this.timeZone = opts.timeZone;
    if (!existsSync(this.pendingDir)) mkdirSync(this.pendingDir, { recursive: true });
    // Slots and queued fires are server-owned state that must outlive a
    // restart (spec/08 ## Concurrency), so both are read back at construction:
    // the queue so nothing queued is lost, the slots so a restart does not
    // start a second build on top of one still running.
    this.loadSlots();
    this.pruneExecFires();
    this.statusUnsub = this.hostLink.onStatus((s) => {
      if (s === 'online') {
        // Reconcile BEFORE releasing anything: the chat index is only current
        // once a host is back, so this is the first moment the server can tell
        // which of its restored slots are real.
        this.reconcileSlots();
        this.flush();
        this.drainAll();
      }
    });
    // The run entry for every fire comes from what the host says back.
    this.eventUnsub = this.hostLink.onEvent((event, fromHostId) => {
      this.onHostEvent(event, fromHostId);
    });
    // If we boot up with the host already online, flush at startup too.
    if (this.hostLink.status() === 'online') {
      // Defer to next tick so callers wiring this up have a chance to attach.
      queueMicrotask(() => {
        this.reconcileSlots();
        this.flush();
        this.drainAll();
      });
    }
    // Held fires wait on the clock, not on a host event, so something has to
    // look at the clock. Once a minute is finer than the window's HH:MM edges.
    this.heldTimer = setInterval(() => {
      this.releaseHeld();
      this.checkLate();
    }, HELD_CHECK_MS);
    this.heldTimer.unref();
  }

  close(): void {
    this.closed = true;
    if (this.heldTimer) {
      clearInterval(this.heldTimer);
      this.heldTimer = null;
    }
    if (this.statusUnsub) {
      this.statusUnsub();
      this.statusUnsub = null;
    }
    if (this.eventUnsub) {
      this.eventUnsub();
      this.eventUnsub = null;
    }
    for (const waiters of this.awaiting.values()) {
      for (const w of waiters) clearTimeout(w.timer);
    }
    this.awaiting.clear();
    // Slot timers only; the slot RECORDS stay on disk so the next process
    // knows what was in flight when this one stopped.
    for (const held of this.slots.values()) {
      for (const s of held) if (s.timer) clearTimeout(s.timer);
    }
    this.slots.clear();
    this.workedSince.clear();
  }

  // -------------------------------------------------------------------------
  // Run outcomes — spec/08 ## Execution model step 6.

  /**
   * Park a dispatched fire until its host reports what happened to it.
   *
   * `waitMs` overrides the "is anyone home" bound for a fire whose ONLY answer
   * comes when the work itself is done — a `script` action, whose result event
   * arrives after the command has run. Bounding that at the ack timeout would
   * record a dispatch-error for every script taking longer than 20 seconds
   * while it was still happily running.
   */
  private await_(entry: Omit<AwaitedOutcome, 'timer'>, waitMs?: number): void {
    const bound = waitMs ?? this.ackTimeoutMs;
    const timer = setTimeout(() => {
      const w = this.take(entry.chatId, entry.localId);
      if (!w) return;
      let resendFailed: string | undefined;
      if (w.resend !== undefined && (w.resend.ackAttempt ?? 0) < this.ackRetries) {
        try {
          this.resendUnanswered(w, w.resend);
          return;
        } catch (err) {
          // Thrown from this timer it exited the server, with the fire already
          // off the waiting list and no run recorded. It is a dispatch-error.
          resendFailed = (err as Error).message;
          this.logger.error(
            { err, jobId: w.jobId, hostId: w.hostId },
            'jobs: could not queue the fire to be sent again',
          );
        }
      }
      this.writeRun(w, {
        status: 'dispatch-error',
        error:
          `no answer from host ${w.hostId ?? 'unknown'} within ${bound}ms — the fire was sent but never confirmed` +
          (resendFailed !== undefined ? `, and it could not be queued again: ${resendFailed}` : ''),
      });
      this.logger.error(
        { jobId: w.jobId, hostId: w.hostId, chatId: w.chatId },
        'jobs: dispatch unconfirmed by host, recorded dispatch-error',
      );
      // Unconfirmed means it never landed, so nothing is running behind this
      // slot — give it back rather than making the queue wait out the bound.
      const slot = this.takeSlot(w.chatId, w.localId);
      if (slot) this.drain(scopeOf(slot));
    }, bound);
    // A pending run outcome must never hold the process open.
    timer.unref?.();
    const list = this.awaiting.get(entry.chatId) ?? [];
    list.push({ ...entry, timer });
    this.awaiting.set(entry.chatId, list);
  }

  /**
   * The host did not answer a fire inside the ack window. It may have been
   * frozen or mid-reconnect rather than gone, so the fire goes back to the
   * host's buffer to be sent again after a short wait, and the slot it took
   * goes back with it. Only when the resends run out is it a dispatch-error.
   */
  private resendUnanswered(w: AwaitedOutcome, entry: PendingEntry): void {
    const attempt = (entry.ackAttempt ?? 0) + 1;
    writeFileSync(
      join(this.pendingDir, entry.filename),
      `${JSON.stringify({ ...entry, ackAttempt: attempt, retryAfter: this.nowMs() + this.ackRetryDelayMs })}\n`,
      'utf8',
    );
    this.logger.warn(
      { jobId: w.jobId, hostId: w.hostId, chatId: w.chatId, attempt, of: this.ackRetries },
      'jobs: host did not answer the fire, will send it again',
    );
    const slot = this.takeSlot(w.chatId, w.localId);
    if (slot) this.drain(scopeOf(slot));
    // +1ms: a timer can fire a millisecond ahead of Date.now(), and the pump would then
    // skip this entry as not yet due with nothing left to wake it again.
    const wake = setTimeout(() => this.schedulePump(), this.ackRetryDelayMs + 1);
    wake.unref?.();
  }

  /** Fires sent to a host that it has not yet answered. A script answers when its command ends, so it is not counted. */
  private unackedFor(hostId: string | null): number {
    let n = 0;
    for (const list of this.awaiting.values()) {
      for (const w of list) if (w.hostId === hostId && w.actionType !== 'script') n += 1;
    }
    return n;
  }

  /** Whether a host has room for another fire before it has answered the ones it has. */
  private hostHasRoom(hostId: string | null): boolean {
    return hostId === null || this.unackedFor(hostId) < this.maxUnackedPerHost;
  }

  /** Release whatever was waiting on an answer or a retry delay, once, on the next tick. */
  private schedulePump(): void {
    if (this.pumpScheduled || this.closed) return;
    this.pumpScheduled = true;
    queueMicrotask(() => {
      this.pumpScheduled = false;
      if (this.closed) return;
      this.flush();
      this.drainAll();
    });
  }

  /** Remove and return the oldest waiter for a chat (optionally by localId). */
  private take(chatId: string, localId?: string): AwaitedOutcome | null {
    const list = this.awaiting.get(chatId);
    if (!list || list.length === 0) return null;
    const idx = localId === undefined ? 0 : list.findIndex((w) => w.localId === localId);
    if (idx < 0) return null;
    const [w] = list.splice(idx, 1);
    if (list.length === 0) this.awaiting.delete(chatId);
    if (!w) return null;
    clearTimeout(w.timer);
    // An answer frees the host's next buffered fire.
    this.schedulePump();
    return w;
  }

  /** The most recently registered spawn waiter, for the host's placeholder id. */
  private takeAnySpawn(): AwaitedOutcome | null {
    let newest: { chatId: string; w: AwaitedOutcome } | null = null;
    for (const [chatId, list] of this.awaiting) {
      for (const w of list) {
        if (newest === null || w.ts >= newest.w.ts) newest = { chatId, w };
      }
    }
    if (!newest) return null;
    return this.take(newest.chatId, newest.w.localId);
  }

  private onHostEvent(event: WireEvent, fromHostId: string | null): void {
    // A host's folders.list closes its chat re-announcement: any `ensure` held
    // for it can now be decided. Deferred a tick so the ChatRegistry, which
    // observes the same frame, has marked the host reported whatever order the
    // two listeners run in.
    if (event.type === 'folders.list') {
      queueMicrotask(() => {
        // The host has now said what state its chats are in, which may differ
        // from what the mirror restored from disk: settle any restored slot
        // whose chat turns out to have finished.
        this.reconcileSlots();
        this.flush();
        this.drainAll();
      });
      return;
    }
    // A held slot lasts until its chat stops working (spec/08 ## Concurrency).
    // This is the same stream the ChatRegistry mirrors, so the gate sees a
    // chat's activity at the moment the registry does.
    // The status is the server's own, put on by the registry's gate.
    if (event.type === 'chat.state') {
      const phase = turnPhase(event.chatStatus);
      if (phase === undefined) return;
      this.observeChatActivity(event.chatId, phase, event.chatStatus?.limit?.resumeAt ?? null);
      return;
    }
    if (event.type === 'chat.spawned') {
      const w = this.take(event.chatId);
      if (!w) return;
      this.writeRun(w, { status: 'ok', chatId: event.chatId });
      return;
    }
    if (event.type === 'chat.input_ack') {
      const w = this.take(event.chatId, event.localId);
      if (!w) return;
      this.writeRun(w, { status: 'ok', chatId: event.chatId });
      return;
    }
    if (event.type === 'job.exec_result') {
      // A GATE's command answering (spec/08 § Gate). Checked first and returns
      // early: a gate holds no slot and settles no fire, so none of the script
      // action's bookkeeping below applies to it.
      const gateKey = gateFireKey(event.fireId);
      const gated = this.gating.get(gateKey);
      if (gated) {
        this.gating.delete(gateKey);
        const tail = [event.stdout, event.stderr].filter((t) => t.length > 0).join('\n');
        // The VERDICT is read from stdout alone — a gate's decision is something
        // it says deliberately, and stderr is where a shell's own noise lands.
        // The row keeps both, because the noise is what explains a fault.
        this.settleGate(gated, event.exitCode, event.stdout, tail, event.error);
        return;
      }
      // spec/08 § Action — `script`. The command has finished (or failed to
      // start, or been killed on its timeout); this is the only thing that
      // settles a script fire, and the only thing that frees its slot.
      const key = execFireKey(event.fireId);
      const w = this.take(key);
      const kept = this.takeExecFire(event.fireId);
      if (!w && kept) {
        // Past the wait window, or after a server restart: the run was
        // recorded as unanswered (or not at all). The host's answer is the
        // truth about it, so it is recorded against the same fire.
        this.recordLateExec(event, kept);
      }
      if (w) {
        const tail = [event.stdout, event.stderr].filter((t) => t.length > 0).join('\n');
        // The chat the command started, if it said so. Read from STDOUT only:
        // the announcement is a deliberate statement by the gate, and stderr is
        // where a shell's own noise lands (see `SCRIPT_CHAT_MARKER`).
        const announced = parseScriptChatId(event.stdout);
        const chat = announced === null ? {} : { chatId: announced };
        this.writeRun(
          w,
          event.ok
            ? { status: 'ok', exitCode: event.exitCode, output: tail, ...chat }
            : {
                status: 'dispatch-error',
                error:
                  event.error ??
                  `command exited ${event.exitCode === null ? 'without a code' : String(event.exitCode)}`,
                exitCode: event.exitCode,
                output: tail,
                ...chat,
              },
        );
        if (!event.ok) {
          this.logger.error(
            { jobId: event.jobId, exitCode: event.exitCode, err: event.error },
            'jobs: script action failed',
          );
        }
      }
      const slot = this.takeSlot(key, w?.localId);
      if (slot) this.drain(scopeOf(slot));
      return;
    }
    if (event.type === 'chat.error') {
      const w =
        event.chatId === PENDING_SPAWN_PLACEHOLDER ? this.takeAnySpawn() : this.take(event.chatId);
      // No waiter means the fire was already settled `ok` - the host accepted
      // it and created the chat. The chat has now failed anyway. That is still
      // this job's outcome, so record it against the job rather than dropping
      // it: a spawn that lands and then dies is indistinguishable, in the run
      // log, from one that worked.
      if (!w) {
        this.recordChatError(event.chatId, event.error, fromHostId);
        return;
      }
      // spec/08 ## Logs: name the host and carry ITS error text. `fromHostId`
      // is the host that actually raised it (authoritative); the addressed
      // host is the fallback label when the link could not attribute it.
      const host = fromHostId ?? w.hostId ?? 'unknown';
      this.writeRun(w, {
        status: 'dispatch-error',
        error: `host ${host} refused the action: ${event.error.code}: ${event.error.message}`,
      });
      this.logger.error(
        { jobId: w.jobId, hostId: host, code: event.error.code, err: event.error.message },
        'jobs: host refused the dispatched action',
      );
      // A refused fire is not in flight — its slot goes back now rather than
      // waiting for an idle from a chat that was never created.
      const slot = this.takeSlot(w.chatId, w.localId);
      if (slot) this.drain(scopeOf(slot));
      return;
    }
  }

  /**
   * A chat that a job spawned has errored after its fire was already recorded
   * `ok`. Append a second entry for that job so the failure is visible where
   * someone would look for it. Chats nobody's job owns are ignored - the
   * dispatcher only speaks for its own fires.
   */
  private recordChatError(
    chatId: string,
    error: { code: string; message: string },
    fromHostId: string | null,
  ): void {
    // A session the host refused to resume is RECOVERABLE, and only here can
    // anyone act on it: the refusal has just marked the chat `errored`, which
    // is the state chatRunner's own pre-flight lets the next turn start fresh
    // from. So send that next turn — once — instead of logging the failure and
    // dropping the job's work. Retried at most once per chat (cleared whenever
    // a later fire for it is sent), so a chat that stays broken records its
    // error and stops rather than looping.
    const retry =
      error.code === 'claude_session_missing' ? this.lastEnsureEntry.get(chatId) : undefined;
    const willRetry = retry !== undefined && !this.sessionRetried.has(chatId);

    const held = this.slots.get(chatId) ?? [];
    // A slot carries the fire's own trigger and action, so prefer it. A job
    // with no concurrency limit holds no slot at all (see acquireSlot), and
    // its chats fail just the same — the persisted chatId → jobId link covers
    // those, at the cost of not knowing which trigger fired.
    const attributions: Array<{
      jobId: string;
      trigger: RunTrigger;
      actionType: JobAction['type'];
      hostId: string | null;
      folder?: string;
    }> = held.map((slot) => ({
      jobId: slot.jobId,
      trigger: slot.trigger,
      actionType: slot.actionType,
      hostId: slot.hostId,
      ...(slot.folder !== undefined ? { folder: slot.folder } : {}),
    }));
    if (attributions.length === 0) {
      const linkedJobId = this.chatLinks?.get(chatId) ?? null;
      // Unattributable: nothing to write to a job's run log. The RETRY below
      // still runs — it is keyed on the chat, not on knowing whose job it was,
      // and dropping the work because the attribution is missing would be the
      // very failure this exists to stop.
      if (linkedJobId !== null) {
        // The fire that made this chat wrote its own `ok` row when the spawn
        // landed, so its trigger and action are read back off that rather
        // than guessed, since a 03:00 cron fire was being logged as `manual`.
        const own = this.fireRowFor(linkedJobId, chatId);
        attributions.push({
          jobId: linkedJobId,
          trigger: own?.trigger ?? 'manual',
          actionType: own?.action?.type ?? 'spawn',
          hostId: fromHostId ?? own?.action?.hostId ?? null,
          ...(own?.action?.folder !== undefined ? { folder: own.action.folder } : {}),
        });
      }
    }
    for (const at of attributions) {
      this.logs.appendRun({
        ts: Date.now(),
        jobId: at.jobId,
        status: 'chat-error',
        trigger: at.trigger,
        error: willRetry
          ? `chat ${chatId} failed: ${error.code}: ${error.message} — its session was gone, so the fire is being retried once and will start a fresh session`
          : `chat ${chatId} failed: ${error.code}: ${error.message}`,
        action: {
          type: at.actionType,
          chatId,
          ...(at.hostId !== null ? { hostId: at.hostId } : {}),
          ...(at.folder !== undefined ? { folder: at.folder } : {}),
        },
      });
      this.logger.error(
        { jobId: at.jobId, chatId, hostId: fromHostId ?? at.hostId, code: error.code },
        'jobs: a chat this job spawned has errored',
      );
    }

    if (willRetry && retry !== undefined) {
      this.sessionRetried.add(chatId);
      this.logger.warn(
        { chatId, jobId: retry.jobId },
        'jobs: resending an ensure fire whose chat had lost its session',
      );
      // A fresh localId: the host dedupes on it, and the refused delivery
      // already consumed the original. No slot is taken — the first attempt's
      // slot was released when the chat errored, and taking a second would
      // count one fire twice against the job's concurrency.
      // Narrowed, not cast: only `chat.input` fires are retained (see `send`),
      // and it is the one event in the union that carries a `localId`.
      if (retry.event.type === 'chat.input') {
        const localId = `${retry.localId}-r`;
        this.send(
          { ...retry, localId, event: { ...retry.event, localId } },
          { takeSlot: false, isRetry: true },
        );
      }
    }
  }

  private execFirePath(fireId: string): string {
    return join(this.execFiresDir, `${fireId.replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
  }

  private keepExecFire(record: ExecFireRecord): void {
    try {
      if (!existsSync(this.execFiresDir)) mkdirSync(this.execFiresDir, { recursive: true });
      writeFileSync(this.execFirePath(record.fireId), JSON.stringify(record), 'utf8');
    } catch (err) {
      this.logger.error(
        { jobId: record.jobId, fireId: record.fireId, err: (err as Error).message },
        'jobs: could not keep a script fire for its result; a late result will not be recorded',
      );
    }
  }

  /** Remove and return what was kept about a script fire, if anything. */
  private takeExecFire(fireId: string): ExecFireRecord | null {
    const path = this.execFirePath(fireId);
    if (!existsSync(path)) return null;
    let record: ExecFireRecord | null = null;
    try {
      record = parsePersisted(readFileSync(path, 'utf8')) as ExecFireRecord;
    } catch (err) {
      this.logger.error(
        { fireId, err: (err as Error).message },
        'jobs: unreadable script fire record',
      );
    }
    try {
      rmSync(path);
    } catch (err) {
      this.logger.error(
        { fireId, err: (err as Error).message },
        'jobs: could not remove a script fire record',
      );
    }
    return record;
  }

  /** Records of script fires no host has answered in a month are given up on. */
  private pruneExecFires(): void {
    if (!existsSync(this.execFiresDir)) return;
    const cutoff = this.nowMs() - EXEC_FIRE_RECORD_MAX_AGE_MS;
    for (const filename of readdirSync(this.execFiresDir)) {
      if (!filename.endsWith('.json')) continue;
      const path = join(this.execFiresDir, filename);
      try {
        const record = parsePersisted(readFileSync(path, 'utf8')) as ExecFireRecord;
        if (record.ts >= cutoff) continue;
        this.logger.warn(
          { jobId: record.jobId, fireId: record.fireId },
          'jobs: no host ever reported this script fire; its record is removed',
        );
      } catch {
        this.logger.warn({ filename }, 'jobs: malformed script fire record, removing');
      }
      rmSync(path, { force: true });
    }
  }

  /**
   * A script's result that arrived after its wait window, or after a server
   * restart lost the wait. Written as a row for the same fire (same `fireId`
   * and fire time, `late: true`), which the run log shows in place of the
   * "no answer from host" row it supersedes (spec/08 ## Logs).
   */
  private recordLateExec(event: JobExecResultEvent, kept: ExecFireRecord): void {
    const tail = [event.stdout, event.stderr].filter((t) => t.length > 0).join('\n');
    const announced = parseScriptChatId(event.stdout);
    const error = event.ok
      ? undefined
      : (event.error ??
        `command exited ${event.exitCode === null ? 'without a code' : String(event.exitCode)}`);
    this.logs.appendRun({
      ts: kept.ts,
      jobId: kept.jobId,
      fireId: kept.fireId,
      late: true,
      status: event.ok ? 'ok' : 'dispatch-error',
      trigger: kept.trigger,
      payloadDigest: kept.payloadDigest,
      ...(error !== undefined ? { error } : {}),
      action: {
        type: 'script',
        ...(announced !== null ? { chatId: announced } : {}),
        exitCode: event.exitCode,
        ...(tail.length > 0 ? { output: tail } : {}),
        ...(kept.hostId !== null ? { hostId: kept.hostId } : {}),
        ...(kept.folder !== undefined ? { folder: kept.folder } : {}),
      },
    });
    this.logger.warn(
      { jobId: kept.jobId, fireId: kept.fireId, ok: event.ok, err: error },
      'jobs: a script result arrived after its wait; recorded against its fire',
    );
    if (!event.ok) return;
    this.expireIfOneOff(kept.jobId);
    // The unanswered row already fired the followers that take any outcome;
    // only the ones waiting for success are news now.
    this.fireFollowers(kept.jobId, 'ok', announced ?? undefined, { successOnly: true });
  }

  /** Write the settled run entry for one fire. */
  private writeRun(
    w: AwaitedOutcome,
    outcome:
      | { status: 'ok'; chatId: string }
      // A `script` fire settles with no chat of the SERVER's making: its exit
      // code and output tail are the record (spec/08 § Action — `script`).
      // `chatId` is there when the command announced one itself — a gate that
      // found work spawns through the CLI, so the chat exists but no
      // `chat.spawned` ever reached us (see `SCRIPT_CHAT_MARKER`).
      | { status: 'ok'; exitCode: number | null; output: string; chatId?: string }
      | {
          status: 'dispatch-error';
          error: string;
          exitCode?: number | null;
          output?: string;
          chatId?: string;
        },
  ): void {
    const script = 'exitCode' in outcome;
    const fireId = fireIdOfExecKey(w.chatId);
    this.logs.appendRun({
      ts: w.ts,
      jobId: w.jobId,
      ...(fireId !== null ? { fireId } : {}),
      status: outcome.status,
      trigger: w.trigger,
      payloadDigest: w.payloadDigest,
      ...(outcome.status === 'dispatch-error' ? { error: outcome.error } : {}),
      action: {
        type: w.actionType,
        // A fire that did not land has NO chat — spec/08 ## Logs exists to
        // catch exactly the case where the log claims one that isn't there. A
        // script fire opens none of the server's, so its chat is only ever the
        // one the command itself announced, which a FAILING fire can also have
        // done (spawned, then fell over) — hence not gated on `ok`.
        ...(outcome.chatId !== undefined ? { chatId: outcome.chatId } : {}),
        ...(script ? { exitCode: outcome.exitCode ?? null } : {}),
        ...(script && outcome.output !== undefined && outcome.output.length > 0
          ? { output: outcome.output }
          : {}),
        // A gated fire's row shows what the gate said when it let it through —
        // the `run` half of the same record that a hold writes (spec/08 § Gate).
        // A `script` action has output of its own and keeps it.
        ...(!script && w.gateOutput !== undefined ? { output: w.gateOutput } : {}),
        ...(w.hostId !== null ? { hostId: w.hostId } : {}),
        ...(w.folder !== undefined ? { folder: w.folder } : {}),
      },
    });
    // A one-off job retires on its first SUCCESSFUL fire (spec/08 § One-off
    // jobs). Only `ok` counts: a `dispatch-error` never did the thing the job
    // exists to do, so the job stays live for its next trigger. The store
    // decides whether there is anything to retire (not one-off / already
    // stamped → no-op), so a second fire settling ok changes nothing.
    if (outcome.status === 'ok') this.expireIfOneOff(w.jobId);
    this.fireFollowers(w.jobId, outcome.status, outcome.chatId);
  }

  /**
   * Fire every enabled job whose `follows` trigger names `jobId` and accepts
   * this outcome (spec/08 § Follows). Isolated like `expireIfOneOff`: a
   * follower that fails to fire is logged on its own run row and can never
   * cost the followed job its run entry.
   */
  private fireFollowers(
    jobId: string,
    status: 'ok' | 'dispatch-error',
    chatId?: string,
    opts: { successOnly?: boolean } = {},
  ): void {
    if (!this.jobs) return;
    for (const follower of this.jobs.list()) {
      const t = follower.trigger;
      if (t.type !== 'follows' || t.jobId !== jobId || !jobFires(follower)) continue;
      if (t.on !== 'any' && status !== 'ok') continue;
      if (opts.successOnly === true && t.on === 'any') continue;
      const payload = filterContext(this.nowMs(), {
        followedJobId: jobId,
        status,
        ...(chatId !== undefined ? { chatId } : {}),
      });
      void this.fireFollower(follower, payload, 'follows');
    }
  }

  private async fireFollower(
    follower: Job,
    payload: ReturnType<typeof filterContext>,
    trigger: 'follows',
  ): Promise<void> {
    const base = {
      ts: this.nowMs(),
      jobId: follower.id,
      trigger,
      payloadDigest: digestPayload(payload),
    };
    try {
      if (!(await evaluateFilter(follower.filter, payload))) {
        this.logs.appendRun({ ...base, status: 'filter-rejected' });
        return;
      }
      this.dispatch(follower, payload, trigger);
    } catch (err) {
      const message = (err as Error).message;
      this.logger.error({ jobId: follower.id, err: message }, 'jobs: follower dispatch failed');
      this.logs.appendRun({
        ...base,
        status: follower.filter ? 'filter-error' : 'dispatch-error',
        error: message,
      });
    }
  }

  /**
   * Retire the job behind a fire that just settled ok, if it is a one-off that
   * has not already retired. Isolated from `writeRun` so a store failure can
   * never cost us the run entry that was already written — the run log is the
   * record of what happened and must not be undone by a bookkeeping write.
   */
  private expireIfOneOff(jobId: string): void {
    if (!this.jobs) return;
    let expired;
    try {
      expired = this.jobs.expireOneOff(jobId, this.nowMs());
    } catch (err) {
      this.logger.error(
        { jobId, err },
        'jobs: failed to retire one-off job after a successful fire',
      );
      return;
    }
    if (expired) this.logger.info({ jobId }, 'jobs: one-off job retired after its first ok fire');
  }

  // -------------------------------------------------------------------------
  // Append queueing — spec/08 § Queueing.

  /**
   * The generation of an `append` job's durable chat this fire belongs to. A
   * fire after the chat has been idle `idleTimeoutMs`, has lived `resetAfterMs`
   * or has taken `resetAfterMessages` fires — or, with `followActivity`, has
   * finished its turn — moves to the next generation — a
   * new chat id, so the old chat is left intact. Any other mode is always 0.
   *
   * Server-owned state under `<dataDir>/append`, written atomically. An
   * unreadable file throws: guessing a generation would either append into a
   * chat that should have reset or reset one that should not.
   */
  /** `followActivity`: has the current generation's chat finished its turn? */
  private appendChatFinished(
    jobId: string,
    keySlug: string | undefined,
    state: AppendState,
    now: number,
  ): boolean {
    const chatId = ensureChatId(jobId, keySlug, state.generation);
    const activity = this.chatPhase(chatId);
    // Unknown (mirror has not heard of it, e.g. after a restart): cannot vouch
    // that it finished, and splitting a running chat is worse than not.
    if (activity === null || WORKING_PHASES.has(activity)) return false;
    // A chat reports idle before its first turn begins.
    return now - state.lastFireAt >= APPEND_START_GRACE_MS;
  }

  /**
   * `shareKey`: the existing chat, owned by any OTHER job, for this subject
   * slug — so one subject stays in one conversation across jobs. An `append`
   * job that has reset lives at `…-<slug>-g<N>`, so the highest generation
   * wins. Null if none; `ambiguous` when different jobs tie on the highest
   * generation (no guessing).
   */
  private sharedKeyChat(
    keySlug: string,
    ownJobId: string,
  ): { chatId: string } | { ambiguous: string[] } | null {
    const ids = this.chatLinks?.chatIds?.() ?? [];
    const prefix = 'jobchat-j_';
    const base = `-${keySlug}`;
    let best = -1;
    let bestIds: string[] = [];
    for (const id of ids) {
      if (!id.startsWith(prefix)) continue;
      const gen = /-g(\d+)$/.exec(id);
      // A slug may itself end in `-g<N>`; the generation reading is tried first,
      // then the bare slug.
      const candidates: Array<[string, number]> = [];
      if (gen?.[1] !== undefined && id.endsWith(`${base}-g${gen[1]}`)) {
        candidates.push([id.slice(0, -`${base}-g${gen[1]}`.length), Number(gen[1])]);
      }
      if (id.endsWith(base)) candidates.push([id.slice(0, -base.length), 0]);
      for (const [owner, generation] of candidates) {
        const jobId = owner.slice('jobchat-'.length);
        if (jobId.includes('-') || jobId === ownJobId) continue;
        if (!this.ensureSpawned.has(id) && !this.chatExists(id)) continue;
        if (generation > best) {
          best = generation;
          bestIds = [id];
        } else if (generation === best) bestIds.push(id);
        break;
      }
    }
    if (bestIds.length === 0) return null;
    const owners = new Set(bestIds.map((id) => id.slice(prefix.length - 2).split(/-/)[0]));
    if (bestIds.length > 1 && owners.size > 1) return { ambiguous: bestIds };
    return { chatId: bestIds[0] as string };
  }

  private appendGeneration(job: Job, keySlug: string | undefined): number {
    const q = job.queueing;
    if (q?.mode !== 'append') return 0;
    const now = this.nowMs();
    const file = join(this.appendDir, `${ensureChatId(job.id, keySlug)}.json`);
    let state: AppendState | undefined;
    if (existsSync(file)) state = parsePersisted(readFileSync(file, 'utf8')) as AppendState;
    if (
      state === undefined ||
      (q.idleTimeoutMs !== undefined && now - state.lastFireAt >= q.idleTimeoutMs) ||
      (q.resetAfterMs !== undefined && now - state.startedAt >= q.resetAfterMs) ||
      (q.resetAfterMessages !== undefined && state.count >= q.resetAfterMessages) ||
      (q.followActivity === true && this.appendChatFinished(job.id, keySlug, state, now))
    ) {
      state = {
        generation: state === undefined ? 0 : state.generation + 1,
        startedAt: now,
        lastFireAt: now,
        count: 0,
      };
    }
    state.lastFireAt = now;
    state.count += 1;
    if (!existsSync(this.appendDir)) mkdirSync(this.appendDir, { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(state), 'utf8');
    renameSync(tmp, file);
    return state.generation;
  }

  // -------------------------------------------------------------------------
  // Concurrency gate — spec/08 ## Concurrency.

  /** The gate's view of one job: what it is running and what is waiting. */
  counts(jobId: string): JobConcurrencyCounts {
    return {
      inFlight: this.inFlightFor(jobId, true),
      queued: this.listQueuedForJob(jobId, true).length,
    };
  }

  /**
   * The same state as `counts`, listed rather than counted: the fires this job
   * has in flight (oldest first, the order their slots free) and the fires
   * waiting behind its limit (FIFO, the order they will be released).
   */
  queue(jobId: string): JobQueueView {
    const inFlight: JobQueueInFlightEntry[] = [];
    for (const held of this.slots.values()) {
      for (const s of held) {
        if (s.jobId !== jobId) continue;
        inFlight.push({
          chatId: s.chatId,
          localId: s.localId,
          startedAt: s.acquiredAt,
          trigger: s.trigger,
          actionType: s.actionType,
          hostId: s.hostId,
          ...(s.folder !== undefined ? { folder: s.folder } : {}),
        });
      }
    }
    // `slots` is keyed by chat, so iterating it yields no useful order at all
    // — the oldest slot is the next one to free, so that is the order to show.
    inFlight.sort((a, b) => a.startedAt - b.startedAt);
    // `listQueuedForJob` is already sorted by createdAt, which IS the release
    // order (drain takes [0]) — don't re-sort it into something else.
    const queued = this.listQueuedForJob(jobId, true).map((e) => ({
      fireId: e.fireId,
      queuedAt: e.createdAt,
      chatId: e.chatId,
      trigger: e.trigger,
      actionType: e.actionType,
      hostId: e.hostId,
      ...(e.folder !== undefined ? { folder: e.folder } : {}),
    }));
    return { concurrency: this.jobLimits.get(jobId) ?? null, inFlight, queued };
  }

  /** Slots held in one scope — or, with `wholeJob`, across every scope of that job. */
  private inFlightFor(scope: string, wholeJob = false): number {
    let n = 0;
    for (const held of this.slots.values()) {
      for (const s of held) if ((wholeJob ? s.jobId : scopeOf(s)) === scope) n += 1;
    }
    return n;
  }

  /** Does this job already hold a slot on this exact chat? */
  private holdsSlotFor(jobId: string, chatId: string): boolean {
    return (this.slots.get(chatId) ?? []).some((s) => s.jobId === jobId);
  }

  private hostOnline(hostId: string | null): boolean {
    return hostId !== null ? this.hostLink.isOnline(hostId) : this.hostLink.status() === 'online';
  }

  /** Take a slot for a fire about to go out. No limit on the job → no slot. */
  private acquireSlot(entry: PendingEntry): void {
    const concurrency = this.limits.get(scopeOf(entry));
    if (concurrency === undefined) return;
    const record: HeldSlotRecord = {
      jobId: entry.jobId,
      ...(entry.scope !== undefined ? { scope: entry.scope } : {}),
      chatId: entry.chatId,
      localId: entry.localId,
      acquiredAt: this.nowMs(),
      concurrency,
      ...(entry.timeoutMs !== undefined ? { timeoutMs: entry.timeoutMs } : {}),
      trigger: entry.trigger,
      actionType: entry.actionType,
      hostId: entry.hostId,
      ...(entry.folder !== undefined ? { folder: entry.folder } : {}),
    };
    if (!existsSync(this.inflightDir)) mkdirSync(this.inflightDir, { recursive: true });
    const filename = `${entry.jobId}-${entry.localId}.json`;
    writeFileSync(join(this.inflightDir, filename), JSON.stringify(record), 'utf8');
    const slot: HeldSlot = { ...record, filename, timer: null, restored: false };
    this.armSlotTimer(slot);
    const list = this.slots.get(entry.chatId) ?? [];
    list.push(slot);
    this.slots.set(entry.chatId, list);
  }

  /**
   * A chat that dies without ever reporting itself finished must not hold its
   * slot forever (spec/08 ## Concurrency) — after the bound the slot comes
   * back, recorded on the job's runs so the wedge is visible where the user
   * looks, not only in the server log.
   *
   * The bound runs from when the slot was TAKEN, not from now, so a restarted
   * server does not hand a wedged slot a fresh one. That matters more now
   * that an unresolved chat keeps its slot: without it, a server restarting
   * under a dead chat would never reach the bound at all.
   */
  private armSlotTimer(slot: HeldSlot): void {
    const boundMs = slot.timeoutMs ?? this.slotTimeoutMs;
    const remaining = Math.max(0, slot.acquiredAt + boundMs - this.nowMs());
    const timer = setTimeout(() => {
      const taken = this.takeSlot(slot.chatId, slot.localId);
      if (!taken) return;
      this.logs.appendRun({
        ts: this.nowMs(),
        jobId: taken.jobId,
        status: 'slot-timeout',
        trigger: taken.trigger,
        error: `chat ${taken.chatId} held a concurrency slot for ${boundMs}ms without finishing — the chat was stopped and the slot released so the job's queue could move`,
        action: {
          type: taken.actionType,
          chatId: taken.chatId,
          ...(taken.hostId !== null ? { hostId: taken.hostId } : {}),
          ...(taken.folder !== undefined ? { folder: taken.folder } : {}),
        },
      });
      // Stop the run itself, not only the bookkeeping: a chat left working
      // would carry on beside the next fire the released slot starts.
      this.hostLink.send(DISPATCH_SURFACE_ID, { type: 'chat.stop_request', chatId: taken.chatId });
      this.logger.error(
        { jobId: taken.jobId, chatId: taken.chatId, slotTimeoutMs: boundMs },
        'jobs: concurrency slot held past the bound by a chat that never finished, released',
      );
      this.drain(scopeOf(taken));
    }, remaining);
    // A held slot must never hold the process open.
    timer.unref?.();
    slot.timer = timer;
  }

  /** Remove and return a held slot — oldest for the chat, or one by localId. */
  private takeSlot(chatId: string, localId?: string): HeldSlot | null {
    const list = this.slots.get(chatId);
    if (!list || list.length === 0) return null;
    const idx = localId === undefined ? 0 : list.findIndex((s) => s.localId === localId);
    if (idx < 0) return null;
    const [slot] = list.splice(idx, 1);
    if (list.length === 0) {
      this.slots.delete(chatId);
      this.workedSince.delete(chatId);
    }
    if (!slot) return null;
    if (slot.timer) clearTimeout(slot.timer);
    try {
      rmSync(join(this.inflightDir, slot.filename));
    } catch (err) {
      this.logger.error(
        { err: (err as Error).message, filename: slot.filename },
        'jobs: failed to remove in-flight slot record',
      );
    }
    return slot;
  }

  /**
   * A chat the gate is watching changed activity. A freshly-spawned chat is
   * reported idle BEFORE its first turn, so only an idle that FOLLOWS work
   * frees a slot. A chat parked for an automatic retry is still the same
   * in-flight job even though its activity is idle/errored: it keeps the slot
   * until the retry runs and genuinely finishes. Otherwise the next timed fire
   * starts beside it and both perform the same work when the retry wakes.
   */
  private observeChatActivity(
    chatId: string,
    activity: TurnPhase,
    rateLimitResumingAt: number | null,
  ): void {
    if (!this.slots.has(chatId)) return;
    if (WORKING_PHASES.has(activity)) {
      this.workedSince.add(chatId);
      return;
    }
    if (rateLimitResumingAt !== null) return;
    if (activity === 'idle' && !this.workedSince.has(chatId)) return;
    this.workedSince.delete(chatId);
    this.releaseSlot(chatId);
  }

  private releaseSlot(chatId: string): void {
    const slot = this.takeSlot(chatId);
    if (!slot) return;
    this.drain(scopeOf(slot));
  }

  /** Read back the slots and limits a previous process left behind. */
  private loadSlots(): void {
    if (!existsSync(this.inflightDir)) return;
    for (const filename of readdirSync(this.inflightDir)) {
      if (!filename.endsWith('.json')) continue;
      let record: HeldSlotRecord;
      try {
        record = parsePersisted(
          readFileSync(join(this.inflightDir, filename), 'utf8'),
        ) as HeldSlotRecord;
      } catch {
        this.logger.warn({ filename }, 'jobs: malformed in-flight slot record, skipping');
        continue;
      }
      this.limits.set(scopeOf(record), record.concurrency);
      this.jobLimits.set(record.jobId, record.concurrency);
      const slot: HeldSlot = { ...record, filename, timer: null, restored: true };
      this.armSlotTimer(slot);
      const list = this.slots.get(record.chatId) ?? [];
      list.push(slot);
      this.slots.set(record.chatId, list);
    }
    // A queued or buffered fire outlives a restart too, and each carries the
    // limit that was in force — without this the reloaded work would not know
    // what it is waiting for and would go out all at once.
    for (const entry of this.listQueued()) {
      this.limits.set(scopeOf(entry), entry.concurrency);
      this.jobLimits.set(entry.jobId, entry.concurrency);
    }
    for (const entry of this.listPending()) {
      if (entry.concurrency === undefined) continue;
      this.limits.set(scopeOf(entry), entry.concurrency);
      this.jobLimits.set(entry.jobId, entry.concurrency);
    }
  }

  /**
   * Check restored slots against the chat index. Run when a host comes back:
   * a chat still working keeps its slot, a chat the index says has finished
   * gives it back, and a chat the index cannot resolve keeps it too — see
   * below (spec/08 ## Concurrency).
   */
  private reconcileSlots(): void {
    for (const [chatId, held] of [...this.slots]) {
      // Only slots restored from disk need checking — a slot taken in this
      // process is tracked live by the events that created it.
      const restored = held.filter((s) => s.restored);
      if (restored.length === 0) continue;
      const activity = this.chatPhase(chatId);
      if (activity === null) {
        // No answer is not the same as "finished". The mirror is restored from
        // disk at startup, so this is a chat the server has never heard of (or
        // one a host reported as gone), and a chat mid-run is indistinguishable
        // from one that is gone. Freeing here put a second build in the same
        // working tree as a running one. The slot stays held until the chat
        // reports, a host closes its re-announcement, or the bounded wait gives
        // it back — loudly, rather than by forgetting.
        this.logger.warn(
          { chatId, jobIds: restored.map((s) => s.jobId) },
          'jobs: chat not in the mirror yet, keeping its concurrency slot until it reports or the slot times out',
        );
        continue;
      }
      if (WORKING_PHASES.has(activity)) {
        // Still working: keep the slot, but stop treating it as restored so a
        // later reconnect doesn't re-check a slot this process now owns. The
        // chat has demonstrably worked, so its next idle frees the slot.
        for (const s of restored) s.restored = false;
        this.workedSince.add(chatId);
        continue;
      }
      for (const slot of restored) {
        const taken = this.takeSlot(chatId, slot.localId);
        if (!taken) continue;
        this.logger.warn(
          { jobId: taken.jobId, chatId, activity },
          'jobs: released a concurrency slot whose chat is no longer working',
        );
        this.drain(scopeOf(taken));
      }
    }
  }

  // ---- the queue ----------------------------------------------------------

  /**
   * Park a fire behind the limit. Unbounded (spec/08 ## Concurrency): a fire
   * waits, it is never refused — depth is a signal to look at, not a limit to
   * enforce.
   */
  private enqueue(entry: QueuedEntry): 'queued' {
    if (!existsSync(this.queuedDir)) mkdirSync(this.queuedDir, { recursive: true });
    writeFileSync(join(this.queuedDir, entry.filename), `${JSON.stringify(entry)}\n`, 'utf8');
    this.logs.appendRun({
      ts: entry.createdAt,
      jobId: entry.jobId,
      status: 'queued',
      trigger: entry.trigger,
      payloadDigest: entry.payloadDigest,
      action: {
        type: entry.actionType,
        ...(entry.hostId !== null ? { hostId: entry.hostId } : {}),
        ...(entry.folder !== undefined ? { folder: entry.folder } : {}),
      },
    });
    this.logger.info(
      { jobId: entry.jobId, fireId: entry.fireId, concurrency: entry.concurrency },
      'jobs: at concurrency limit, queued the fire',
    );
    return 'queued';
  }

  private listQueued(): QueuedEntry[] {
    // A job with no limit never touches this directory, so a server that has
    // never queued anything has none — reading must not conjure one.
    if (!existsSync(this.queuedDir)) return [];
    const out: QueuedEntry[] = [];
    for (const name of readdirSync(this.queuedDir)) {
      if (!name.endsWith('.jsonl')) continue;
      let raw: string;
      try {
        raw = readFileSync(join(this.queuedDir, name), 'utf8');
      } catch {
        continue;
      }
      const firstLine = raw.split('\n').find((l) => l.length > 0);
      if (!firstLine) continue;
      try {
        out.push(parsePersisted(firstLine) as QueuedEntry);
      } catch {
        this.logger.warn({ filename: name }, 'jobs: malformed queued entry, skipping');
      }
    }
    out.sort((a, b) => a.createdAt - b.createdAt);
    return out;
  }

  private listQueuedForJob(scope: string, wholeJob = false): QueuedEntry[] {
    return this.listQueued().filter((e) => (wholeJob ? e.jobId : scopeOf(e)) === scope);
  }

  /**
   * Release queued fires for one job while it has room. Strictly FIFO: if the
   * oldest fire's host is down the drain stops rather than reaching past it,
   * and the reconnect picks it up.
   */
  private drain(scope: string): void {
    // No limit means nothing holds the queue back: the limit was removed from
    // the job while fires waited behind it, so they all go.
    const limit = this.limits.get(scope) ?? Number.POSITIVE_INFINITY;
    while (this.inFlightFor(scope) < limit) {
      const next = this.listQueuedForJob(scope)[0];
      if (!next) return;
      if (!this.hostOnline(next.hostId)) return;
      if (!this.hostHasRoom(next.hostId)) return;
      try {
        rmSync(join(this.queuedDir, next.filename));
      } catch (err) {
        // Leaving the file would re-send this fire on the next drain, so stop
        // rather than loop on it.
        this.logger.error(
          { err: (err as Error).message, filename: next.filename },
          'jobs: failed to remove queued entry, stopping drain',
        );
        return;
      }
      this.send(next);
    }
  }

  private drainAll(): void {
    const scopes = new Set(this.listQueued().map((e) => scopeOf(e)));
    for (const scope of scopes) this.drain(scope);
  }

  /**
   * Send one prepared fire, take its slot, and park it for its outcome.
   *
   * `takeSlot: false` sends WITHOUT taking one — for a fire delivering into a
   * chat this job already holds a slot on. That chat's slot already stands for
   * the work in flight there; a second slot on the same chat would need a
   * second work-then-idle cycle to come back and would make `inFlight` count
   * messages rather than working chats.
   */
  private send(entry: PendingEntry, opts?: { takeSlot?: boolean; isRetry?: boolean }): void {
    // A job's model belongs to the job: editing it must reach the durable
    // chats it already owns, not only the next one it creates (spec/08 ##
    // Action). The switch rides ahead of the input so the input's turn runs
    // on the new model. Skipped when the chat is already on it, or its model
    // is unknown (a host that reports none) — nothing to compare.
    if (
      entry.actionType === 'continue' &&
      entry.event.type === 'chat.input' &&
      entry.model !== undefined
    ) {
      const current = this.chatModel(entry.event.chatId);
      if (current !== null && current !== entry.model) {
        this.hostLink.send(DISPATCH_SURFACE_ID, {
          type: 'chat.model_request',
          chatId: entry.event.chatId,
          model: entry.model,
        });
      }
    }
    this.hostLink.send(DISPATCH_SURFACE_ID, entry.event);
    // Retain only what a retry could actually re-send: an `ensure` fire that
    // appends to an existing chat. A spawn creates the chat, so it cannot hit
    // the missing-session guard at all.
    //
    // A RETRY is excluded, and that is load-bearing: retaining it would clear
    // `sessionRetried` below, so the one-shot guard would rearm on its own
    // resend and a permanently session-less chat would be retried forever.
    if (!opts?.isRetry && entry.actionType === 'continue' && entry.event.type === 'chat.input') {
      if (this.lastEnsureEntry.size >= JobDispatcher.MAX_RETAINED_ENSURE) {
        const oldest = this.lastEnsureEntry.keys().next();
        if (!oldest.done) this.lastEnsureEntry.delete(oldest.value);
      }
      this.lastEnsureEntry.set(entry.chatId ?? '', entry);
      this.sessionRetried.delete(entry.chatId ?? '');
    }
    if (opts?.takeSlot !== false) this.acquireSlot(entry);
    if (entry.event.type === 'job.exec_request') {
      this.keepExecFire({
        fireId: entry.event.fireId,
        jobId: entry.jobId,
        trigger: entry.trigger,
        payloadDigest: entry.payloadDigest,
        hostId: entry.hostId,
        ...(entry.folder !== undefined ? { folder: entry.folder } : {}),
        ts: entry.createdAt,
      });
    }
    this.await_(
      {
        jobId: entry.jobId,
        trigger: entry.trigger,
        payloadDigest: entry.payloadDigest,
        actionType: entry.actionType,
        chatId: entry.chatId,
        localId: entry.localId,
        ...(entry.gateOutput !== undefined ? { gateOutput: entry.gateOutput } : {}),
        hostId: entry.hostId,
        ...(entry.folder !== undefined ? { folder: entry.folder } : {}),
        ts: entry.createdAt,
        ...(entry.event.type !== 'job.exec_request' ? { resend: entry } : {}),
      },
      // A script answers only when its command finishes: give it its own
      // timeout plus the ack bound to get the result frame back.
      entry.event.type === 'job.exec_request'
        ? entry.event.timeoutMs + this.ackTimeoutMs
        : undefined,
    );
  }

  /**
   * Refuse a fire that cannot be addressed, recording it where the user looks.
   * Written here rather than left to the caller because this is the one
   * outcome the host never gets to report on — there is no host.
   */
  private refuse(
    job: Job,
    payload: unknown,
    trigger: RunTrigger,
    fireId: string,
    error: string,
  ): DispatchResult {
    this.logs.appendRun({
      ts: this.nowMs(),
      jobId: job.id,
      status: 'dispatch-error',
      trigger,
      payloadDigest: digestPayload(payload),
      error,
      action: { type: job.action.type },
    });
    this.logger.error({ jobId: job.id, fireId, err: error }, 'jobs: refused an unaddressable fire');
    return { status: 'rejected', id: fireId };
  }

  /** Render an action's first user-turn with mustache substitution. */
  static renderPrompt(
    action: JobAction,
    payload: unknown,
    triggerType: JobTrigger['type'],
    gated?: GatePassed,
  ): string | undefined {
    // A `script` action delivers no user turn — there is no chat (spec/08 §
    // Action). Nothing to render.
    if (action.type === 'script') return undefined;
    const hasSkill = action.skill !== undefined && action.skill.length > 0;
    const hasPrompt = action.prompt !== undefined && action.prompt.length > 0;
    const view = renderView(payload, gated);
    // A webhook event carries fields no template thought to pick out (a
    // comment's `file_attachment`), so the whole event follows the prompt. A
    // cron/recurrence payload is only `firedAt`, and `includePayload: false` is
    // the job's own opt-out (spec/08 § Action).
    const appendEvent = triggerType === 'webhook' && action.includePayload !== false;
    const eventText = JSON.stringify(view, null, 2);
    const eventShown =
      eventText.length > EVENT_PROMPT_CAP
        ? `${eventText.slice(0, EVENT_PROMPT_CAP)}\n… ${eventText.length - EVENT_PROMPT_CAP} more characters not shown`
        : eventText;
    const eventJson = `Trigger event:\n\`\`\`json\n${eventShown}\n\`\`\``;
    const renderedPrompt = hasPrompt
      ? `${Mustache.render(action.prompt as string, view, {}, NO_ESCAPE)}${appendEvent ? `\n\n${eventJson}` : ''}`
      : undefined;
    if (hasSkill) {
      // Skill + prompt → invoke the skill with the user's prompt as its body.
      // Skill alone → the trigger payload as JSON is the skill's input
      // (spec/08 ## Action) — and a gated job's includes what its gate said,
      // so a skill-only job inherits the gate's findings without anyone
      // writing a template for them.
      const body = renderedPrompt ?? JSON.stringify(view, null, 2);
      return `/${action.skill}\n\n${body}`;
    }
    return renderedPrompt;
  }

  /**
   * Preface an already-rendered first user-turn with the job's autonomy
   * prompt (spec/08 § Autonomy prompt) — the job's own override, or
   * `accountPrompt` (the account-wide `jobAutonomyPrompt` setting) when the
   * job carries none.
   * Every job fires unattended, so every fire carries one; there is no
   * "none" state to skip.
   *
   * Inserted AFTER the `/<skill>` line when the action names one: that line
   * has to stay the very first thing in the message for the chat to read it
   * as a slash command, so the autonomy text lands as the paragraph after it
   * rather than before. Otherwise it simply prefixes the rendered prompt.
   *
   * A `script` action has no chat and so no first user-turn to preface
   * (`renderPrompt` returns `undefined` for it) — passed through untouched.
   * Likewise an action reaching here with neither `skill` nor `prompt` (only
   * possible by going around the REST/RPC validation directly, since
   * `JobAction`'s refinement requires one) has no body to preface either —
   * there is nothing for the autonomy text to introduce, so it stays empty
   * rather than becoming a prompt out of nothing.
   */
  static withAutonomyPrompt(
    action: JobAction,
    rendered: string,
    job: Pick<Job, 'autonomyPrompt'>,
    accountPrompt: string,
  ): string {
    if (action.type === 'script') return rendered;
    const hasSkill = action.skill !== undefined && action.skill.length > 0;
    if (!hasSkill && rendered.length === 0) return rendered;
    const text = jobAutonomyPrompt(job, accountPrompt);
    if (!hasSkill) return `${text}\n\n${rendered}`;
    const skillLine = `/${action.skill}`;
    const rest = rendered.startsWith(skillLine) ? rendered.slice(skillLine.length) : rendered;
    return `${skillLine}\n\n${text}${rest}`;
  }

  /**
   * Dispatch one fire and OWN its run entry: nothing is written here except
   * `buffered` (the host is down, the fire is queued against it —
   * spec/08 ## Action, spec/12). `ok` / `dispatch-error` are written later,
   * from what that host reports back (## Execution model step 6).
   */
  dispatch(job: Job, payload: unknown, trigger: RunTrigger): DispatchResult {
    // The run window comes before even the gate (spec/08 § Run window): a fire
    // outside it costs nothing but a file. A manual run is a person asking for
    // it now, so it is not held.
    if (job.window && trigger !== 'manual' && !inRunWindow(job.window, this.nowMs())) {
      return this.hold(job, payload, trigger);
    }
    // The gate comes FIRST and on its own (spec/08 § Gate). Nothing about the
    // fire is touched until it answers — no slot taken, no queue entry, no
    // buffered pending record — because a held fire must cost exactly one cheap
    // command and leave nothing behind.
    if (job.gate) return this.runGate(job.gate, job, payload, trigger);
    return this.dispatchAction(job, payload, trigger);
  }

  // -------------------------------------------------------------------------
  // Run window — spec/08 § Run window.

  /** Park a fire that arrived outside its job's window. Survives a restart. */
  private hold(job: Job, payload: unknown, trigger: RunTrigger): DispatchResult {
    const fireId = this.idGenerator();
    const ts = this.nowMs();
    if (!existsSync(this.heldDir)) mkdirSync(this.heldDir, { recursive: true });
    const entry: HeldFire = { fireId, jobId: job.id, payload, trigger, heldAt: ts };
    const name = `${String(ts).padStart(15, '0')}-${job.id}-${fireId}.json`;
    const tmp = join(this.heldDir, `${name}.tmp`);
    writeFileSync(tmp, JSON.stringify(entry), 'utf8');
    renameSync(tmp, join(this.heldDir, name));
    this.logs.appendRun({
      ts,
      jobId: job.id,
      status: 'queued',
      trigger,
      payloadDigest: digestPayload(payload),
      action: {
        type: job.action.type,
        ...('hostId' in job.action && job.action.hostId ? { hostId: job.action.hostId } : {}),
      },
    });
    this.logger.info(
      { jobId: job.id, fireId, window: job.window },
      'jobs: outside the run window, held the fire',
    );
    return { status: 'queued', id: fireId };
  }

  private listHeld(): Array<{ name: string; entry: HeldFire }> {
    if (!existsSync(this.heldDir)) return [];
    const out: Array<{ name: string; entry: HeldFire }> = [];
    for (const name of readdirSync(this.heldDir).sort()) {
      if (!name.endsWith('.json')) continue;
      try {
        out.push({
          name,
          entry: parsePersisted(readFileSync(join(this.heldDir, name), 'utf8')) as HeldFire,
        });
      } catch (err) {
        this.logger.error({ filename: name, err }, 'jobs: malformed held fire, skipping');
      }
    }
    return out;
  }

  /** How many fires this job has parked behind its window. */
  heldCount(jobId: string): number {
    return this.listHeld().filter((h) => h.entry.jobId === jobId).length;
  }

  /**
   * Dispatch every held fire whose job's window is now open (or gone), oldest
   * first. A fire whose job was deleted or disabled while it waited is dropped
   * with an error log — nobody asked for it to run any more.
   */
  releaseHeld(): { released: number } {
    let released = 0;
    for (const { name, entry } of this.listHeld()) {
      if (!this.jobs) throw new Error('run windows need the dispatcher to be given `jobs`');
      const job = this.jobs.get(entry.jobId);
      if (!job || !jobFires(job)) {
        this.logger.error(
          { jobId: entry.jobId, fireId: entry.fireId },
          'jobs: job deleted, disabled or archived while a fire was held, dropped it',
        );
        rmSync(join(this.heldDir, name));
        continue;
      }
      if (job.window && !inRunWindow(job.window, this.nowMs())) continue;
      rmSync(join(this.heldDir, name));
      try {
        this.dispatch(job, entry.payload, entry.trigger);
      } catch (err) {
        // The timer that calls this has nobody above it to catch a throw (a
        // template that will not render, say): the fire is already off the
        // held list, so say what became of it in the run log, as cron does.
        const message = (err as Error).message;
        this.logger.error({ jobId: job.id, err: message }, 'jobs: held fire dispatch threw');
        this.logs.appendRun({
          ts: this.nowMs(),
          jobId: job.id,
          status: 'dispatch-error',
          trigger: entry.trigger,
          payloadDigest: digestPayload(entry.payload),
          error: message,
        });
        continue;
      }
      released += 1;
    }
    return { released };
  }

  /**
   * Ask a job's gate, then either run the action or write down why not.
   *
   * The command is sent as a `job.exec_request` like a `script` action's, and
   * `job.exec_result` brings the answer back — see `gateVerdict` for what the
   * exit code means and `settleGate` for what each verdict does.
   */
  private runGate(gate: JobGate, job: Job, payload: unknown, trigger: RunTrigger): DispatchResult {
    const fireId = this.idGenerator();
    const ts = this.nowMs();
    const payloadDigest = digestPayload(payload);

    // A gate we cannot ASK has not said hold — it has said nothing, and a fire
    // must never proceed on a signal nobody read (`gateVerdict`, NO FALLBACK).
    // Deliberately not `buffered` either, which the action path uses for the
    // same offline host: replaying a gate when the host comes back would be
    // answering "is this due?" hours after it was asked.
    if (!this.hostOnline(gate.hostId)) {
      this.logs.appendRun({
        ts,
        jobId: job.id,
        status: 'gate-error',
        trigger,
        payloadDigest,
        error: `gate host ${gate.hostId} is offline, so the gate could not be asked`,
        action: { type: job.action.type, hostId: gate.hostId, folder: gate.folder },
      });
      this.logger.warn(
        { jobId: job.id, fireId, hostId: gate.hostId },
        'jobs: gate host offline, fire not dispatched',
      );
      return { status: 'rejected', id: fireId };
    }

    this.gating.set(gateFireKey(fireId), { job, payload, trigger, ts, payloadDigest });
    const event: JobExecRequestEvent = {
      type: 'job.exec_request',
      hostId: gate.hostId,
      jobId: job.id,
      fireId,
      folder: gate.folder,
      command: gate.command,
      timeoutMs: gate.timeoutMs ?? GATE_DEFAULT_TIMEOUT_MS,
      ...(this.hostTakesPayload(gate.hostId) ? { payload } : {}),
    };
    // Routed by the event's own `hostId`, exactly as a script action's is.
    this.hostLink.send(DISPATCH_SURFACE_ID, event);
    return { status: 'gating', id: fireId, event };
  }

  /**
   * What a gate's answer does. One of exactly three things, and every one of
   * them writes a row — a gate that decided is as much a fact as a fire that
   * ran (spec/08 § Gate).
   */
  private settleGate(
    pending: GatingFire,
    exitCode: number | null,
    stdout: string,
    output: string,
    error: string | undefined,
  ): void {
    const { job, payload, trigger, payloadDigest } = pending;
    const verdict = gateVerdict(exitCode, stdout);
    if (verdict === 'run') {
      // The gate is spent; from here the fire is an ordinary one and takes the
      // slot, the queue and the buffering it always did. The gate's own words go
      // on the row the ACTION writes, so one fire is still one row — and into
      // the action's prompt as `{{gate.stdout}}` (`renderView`), so the work the
      // gate already did is not work the model has to repeat.
      this.dispatchAction(job, payload, trigger, { gateOutput: output, gateStdout: stdout });
      return;
    }
    this.logs.appendRun({
      ts: this.nowMs(),
      jobId: job.id,
      status: verdict === 'hold' ? 'gate-held' : 'gate-error',
      trigger,
      payloadDigest,
      ...(verdict === 'fault' ? { error: gateFaultMessage(exitCode, error) } : {}),
      action: {
        type: job.action.type,
        exitCode,
        ...(output.length > 0 ? { output } : {}),
        ...(job.gate !== undefined && job.gate !== null
          ? { hostId: job.gate.hostId, folder: job.gate.folder }
          : {}),
      },
    });
    if (verdict === 'fault') {
      this.logger.error(
        { jobId: job.id, exitCode, err: error },
        'jobs: gate faulted, fire not dispatched',
      );
    }
  }

  private dispatchAction(
    job: Job,
    payload: unknown,
    trigger: RunTrigger,
    gated?: GatePassed,
  ): DispatchResult {
    const action = job.action;
    const fireId = this.idGenerator();
    const rendered = JobDispatcher.withAutonomyPrompt(
      action,
      JobDispatcher.renderPrompt(action, payload, job.trigger.type, gated) ?? '',
      job,
      this.autonomyPrompt(),
    );
    // Every fire carries the same localId across its event and its run waiter.
    const localId = `job-${job.id}-${fireId}`;

    // Queueing (spec/08 § Queueing). `queue` is the bare limit plus, with a key,
    // a limit per subject; the older `concurrency` is `queue` without a key.
    // `parallel` and `append` carry no limit — append serialises by appending.
    const queueing = job.queueing;
    const limit = queueing?.mode === 'queue' ? (queueing.concurrency ?? 1) : job.concurrency;
    let scope: string | undefined;
    if (queueing?.mode === 'queue' && queueing.key !== undefined) {
      const slug = ensureChatKeySlug(
        Mustache.render(queueing.key, renderView(payload, gated), {}, NO_ESCAPE),
      );
      if (slug === null) {
        // NO FALLBACK: collapsing onto the job-wide queue would serialise
        // unrelated subjects behind each other, which is what the key is for.
        return this.refuse(
          job,
          payload,
          trigger,
          fireId,
          `queueing.key "${queueing.key}" rendered empty for this payload, so the fire names no subject — a keyed queue will not fall back to the job-wide queue`,
        );
      }
      scope = `${job.id}#${slug}`;
    }
    let fireScope = scope ?? job.id;

    let event: ChatSpawnRequestEvent | ChatInputEvent | JobExecRequestEvent;
    // The chat this fire names. For a spawn that is the id the server allocates
    // (the chat exists only once the host confirms it); for an input it is the
    // chat being delivered into.
    let targetChatId: string;
    let ensureInput: ChatInputEvent | undefined;
    if (action.type === 'script') {
      // No chat: the fire is a command on a host (spec/08 § Action — `script`).
      // Everything downstream — the ack waiter, the concurrency slot, the run
      // entry — is keyed on a chat id, so the fire names itself one. It is
      // deliberately not a real chat id and never reaches the log's `chatId`
      // field: `writeRun` omits that for a script, because there is no chat to
      // open (spec/08 ## Logs).
      targetChatId = execFireKey(fireId);
      event = {
        type: 'job.exec_request',
        hostId: action.hostId,
        jobId: job.id,
        fireId,
        folder: action.folder,
        command: action.command,
        timeoutMs: action.timeoutMs ?? SCRIPT_ACTION_DEFAULT_TIMEOUT_MS,
        // What fired it, with the gate's words if a gate passed it — the view
        // a prompt would render against (spec/08 § The command gets the trigger event).
        ...(this.hostTakesPayload(action.hostId) ? { payload: renderView(payload, gated) } : {}),
      };
    } else if (action.type === 'spawn') {
      const chatId = this.idGenerator();
      targetChatId = chatId;
      // Recorded now, not once the host confirms: the id is allocated here,
      // and the row must be taggable from the very first `chat.spawned`
      // round-trip (spec/08 § Action, spec/14 § Sidebar — Automations).
      this.chatLinks?.record(chatId, job.id);
      event = {
        type: 'chat.spawn_request',
        hostId: action.hostId,
        folder: action.folder,
        chatId,
        ...(rendered ? { prompt: rendered } : {}),
        localId,
        // spec/08 § Action. The job's own model where it names one, otherwise
        // the ACCOUNT's `defaultModel` — never left off. Omitting the field
        // leaves it to the host. That used to mean the host's `lastUsedModel`
        // — the model the last chat there happened to run on — which made every
        // job's model a side effect of the last human choice at that keyboard.
        ...this.spawnModelField(action.model),
        // Opt-IN hiding (spec/08 ## Action). A job-spawned chat lands in the
        // active inbox like any other by default: an automated run that stops
        // on a question was otherwise invisible unless the user thought to open
        // `▸ Automations`, so it waited unanswered. `startHidden` is for jobs
        // whose runs are genuinely background noise.
        hidden: action.startHidden === true,
        // spec/08 § Action. Always sent, and `auto` when the action stores
        // nothing — the opposite of `model` above. Omitting the field would
        // resolve the mode through the HOST's default, so raising that default
        // to a blocking mode (a person sitting at that host choosing to be
        // asked) would silently park every unattended job there instead. The
        // job's mode belongs to the job.
        permissionMode: action.permissionMode ?? 'auto',
        // spec/08 § Action — the account the job's chat starts on, if it names one.
        ...(action.preferredAccountId !== undefined
          ? { preferredAccountId: action.preferredAccountId }
          : {}),
        // spec/04 § Goals, spec/08 ## Action — set once, at creation.
        ...(action.goals !== undefined ? { goals: action.goals } : {}),
        ...(action.loop !== undefined ? { loop: action.loop } : {}),
      };
    } else if (action.type === 'continue') {
      // Upsert: one durable chat per job, or — with `key` — one per SUBJECT
      // within the job. First fire for a subject spawns it (with the
      // deterministic id); every later fire delivers into the SAME chat so
      // context accumulates. We treat the chat as existing if either the
      // registry mirror has seen it OR we've already issued its spawn this
      // process (covers the pre-`chat.spawned` window).
      let keySlug: string | undefined;
      if (action.key !== undefined) {
        // The same view the prompt renders against, so a gated `continue` can
        // name its subject from what the gate found (`renderView`) rather than
        // only from what the trigger happened to carry.
        const slug = ensureChatKeySlug(
          Mustache.render(action.key, renderView(payload, gated), {}, NO_ESCAPE),
        );
        if (slug === null) {
          // NO FALLBACK (spec/08 ## Action). Collapsing onto the unkeyed chat
          // would merge unrelated subjects into one conversation — precisely
          // what the key exists to prevent — so the fire is refused and said
          // so on the job's runs, where the user looks.
          return this.refuse(
            job,
            payload,
            trigger,
            fireId,
            `action.key "${action.key}" rendered empty for this payload, so the fire names no subject — a keyed ensure will not fall back to the job-wide chat`,
          );
        }
        keySlug = slug;
        // A bare `concurrency` on a keyed continue limits per subject: one
        // subject's long chat must not queue every other subject's fires
        // (spec/08 ## Concurrency). `queueing` already chose its own scope.
        if (queueing === undefined && limit !== undefined) {
          scope = `${job.id}#${slug}`;
          fireScope = scope;
        }
      }
      let chatId = ensureChatId(job.id, keySlug, this.appendGeneration(job, keySlug));
      if (
        action.shareKey === true &&
        keySlug !== undefined &&
        !this.ensureSpawned.has(chatId) &&
        !this.chatExists(chatId)
      ) {
        const shared = this.sharedKeyChat(keySlug, job.id);
        if (shared !== null && 'ambiguous' in shared) {
          return this.refuse(
            job,
            payload,
            trigger,
            fireId,
            `shareKey: subject "${keySlug}" has live chats in several jobs (${shared.ambiguous.join(', ')}) at the same generation, so the fire will not guess which to join`,
          );
        }
        if (shared !== null) chatId = shared.chatId;
      }
      targetChatId = chatId;
      // Tagged for `▸ Automations` exactly as a spawn's chat is (spec/08 ##
      // Action, spec/14 § Sidebar). Recorded unconditionally rather than only
      // on the creating fire: `record` is idempotent on (chatId, jobId), and a
      // chat created before this existed would otherwise never gain its tag.
      // This is what stops `startHidden` being a black hole here — a hidden
      // ensure chat is still watchable in the Automations group.
      this.chatLinks?.record(chatId, job.id);
      const input: ChatInputEvent = {
        type: 'chat.input',
        chatId,
        message: rendered,
        localId,
        // spec/04 § Hidden — a job tick, not the user: it must not bring a
        // hidden chat into the list.
        source: jobSource(job, payload),
      };
      const exists = this.ensureSpawned.has(chatId) || this.chatExists(chatId);
      if (exists) {
        event = input;
      } else {
        // A miss only means "missing" once the host has reported its chats.
        // Before that (right after a server restart) the durable chat may well
        // exist, and spawning it again is refused by the host as a duplicate id
        // — the fire is lost. So the choice is held until the host reports.
        if (this.hostReported(action.hostId)) this.ensureSpawned.add(chatId);
        else ensureInput = input;
        event = {
          type: 'chat.spawn_request',
          hostId: action.hostId,
          folder: action.folder,
          chatId,
          ...(rendered ? { prompt: rendered } : {}),
          localId,
          // Only on this branch: the model is fixed when the durable chat is
          // created, and every later fire is a plain `chat.input` into it.
          ...this.spawnModelField(action.model),
          ...(action.preferredAccountId !== undefined
            ? { preferredAccountId: action.preferredAccountId }
            : {}),
          // The persistent chat is something the user wants to find and follow,
          // so it lands in the active inbox unless the job says otherwise —
          // same opt-IN flag `spawn` carries (spec/08 ## Action). Read only on
          // this branch because that is the only fire that PLACES a chat: every
          // later fire is a `chat.input` into one that already has a home.
          hidden: action.startHidden === true,
          // Creation-time only, like `spawn`'s; omitted means the host default.
          ...(action.permissionMode !== undefined ? { permissionMode: action.permissionMode } : {}),
          // spec/04 § Goals, spec/08 ## Action — set once, when this fire
          // creates the durable chat.
          ...(action.goals !== undefined ? { goals: action.goals } : {}),
          ...(action.loop !== undefined ? { loop: action.loop } : {}),
        };
      }
    } else {
      targetChatId = action.chatId;
      event = {
        type: 'chat.input',
        chatId: action.chatId,
        message: rendered,
        localId,
        source: jobSource(job, payload),
      };
    }

    // The host THIS fire is addressed to. For a folder-addressed action that is
    // the action's own `hostId`; for a `message` it is the host its target
    // chat lives on. Whether that ONE host is reachable decides sent vs
    // buffered — "any host is attached" would queue a fire for a host that
    // is up while the host the job names is down (spec/08 ## Action).
    const hostId = action.type === 'message' ? this.chatHost(action.chatId) : action.hostId;
    const folder = action.type === 'message' ? undefined : action.folder;
    const ts = this.nowMs();
    const payloadDigest = digestPayload(payload);

    // One description of the fire, whichever of the three things happens to it.
    // The `ensure` spawn-vs-message decision above is part of it and is NOT
    // re-taken later: a fire that queued as a spawn dispatches as a spawn.
    const filename = `${job.id}-${fireId}.jsonl`;
    const entry: PendingEntry = {
      jobName: job.name,
      jobId: job.id,
      fireId,
      event,
      createdAt: ts,
      filename,
      chatId: targetChatId,
      localId,
      trigger,
      payloadDigest,
      actionType: action.type,
      hostId,
      ...(folder !== undefined ? { folder } : {}),
      ...(limit !== undefined ? { concurrency: limit } : {}),
      ...(job.timeoutMinutes !== undefined ? { timeoutMs: job.timeoutMinutes * 60_000 } : {}),
      ...(scope !== undefined ? { scope } : {}),
      ...(ensureInput !== undefined ? { ensureInput } : {}),
      ...(action.type === 'continue' && action.model !== undefined ? { model: action.model } : {}),
      // What the gate said when it let this fire through (spec/08 § Gate). One
      // fire is one row, so the gate's reason rides along to the row the action
      // writes rather than writing a second one for the same fire.
      ...(gated !== undefined && gated.gateOutput.length > 0
        ? { gateOutput: gated.gateOutput }
        : {}),
    };

    // The job definition is the authority on its own limit, and this is the
    // only place the dispatcher sees one. Recording it here (rather than
    // reading the store) keeps the gate to a single source of truth per fire;
    // a limit removed from the job stops applying from its next fire.
    if (limit === undefined) {
      this.limits.delete(fireScope);
      this.jobLimits.delete(job.id);
      // Fires queued under the limit this job just lost would otherwise wait
      // for a slot release that, with no limit, never comes. Release them now,
      // ahead of this fire, so the FIFO order holds.
      for (const queuedScope of new Set(this.listQueuedForJob(job.id, true).map(scopeOf))) {
        this.limits.delete(queuedScope);
        this.drain(queuedScope);
      }
    } else {
      this.limits.set(fireScope, limit);
      this.jobLimits.set(job.id, limit);
    }

    // A fire delivering into a chat this job is ALREADY running skips the gate
    // (spec/08 ## Concurrency). The limit bounds how many chats a job has
    // working at once; this fire opens no new one, it appends to one already
    // counted. Queueing it would be actively wrong: the update would wait for
    // the very run it is meant to correct to finish first, which is the whole
    // point of keying an `ensure` on its subject.
    const intoOwnInFlightChat =
      event.type === 'chat.input' && this.holdsSlotFor(job.id, targetChatId);

    // The gate (spec/08 ## Concurrency). A fire also waits when the job has a
    // queue but a free slot — jumping the line would break the FIFO promise
    // for work that has already been waiting.
    if (limit !== undefined && !intoOwnInFlightChat && ensureInput === undefined) {
      const waiting = this.listQueuedForJob(fireScope).length;
      if (waiting > 0 || this.inFlightFor(fireScope) >= limit) {
        const status = this.enqueue({ ...entry, concurrency: limit });
        return { status, id: fireId, event };
      }
    }

    if (ensureInput === undefined && this.hostOnline(hostId)) {
      // The run is written when this host answers — not now.
      this.send(entry, { takeSlot: !intoOwnInFlightChat });
      return { status: 'sent', id: fireId, event };
    }

    // The addressed host is offline — buffer against it (spec/12 § Cron fires
    // while a host is down) and log the fire as pending against that host.
    appendFileSync(join(this.pendingDir, filename), `${JSON.stringify(entry)}\n`, 'utf8');
    this.logs.appendRun({
      ts,
      jobId: job.id,
      status: 'buffered',
      trigger,
      payloadDigest,
      action: {
        type: action.type,
        ...(hostId !== null ? { hostId } : {}),
        ...(folder !== undefined ? { folder } : {}),
      },
    });
    this.logger.warn(
      { jobId: job.id, fireId, hostId, eventType: event.type },
      ensureInput !== undefined
        ? 'jobs: ensure chat not yet reported by its host, buffered until it reports'
        : 'jobs: addressed host offline, buffered action',
    );
    this.enforceCap(job.id);
    return { status: 'buffered', id: fireId, event };
  }

  private enforceCap(jobId: string): void {
    const entries = this.listPendingForJob(jobId);
    while (entries.length > this.cap) {
      const oldest = entries.shift();
      // Defensive: the while condition guarantees entries has at least one
      // element here, so shift() always returns one — unreachable given the
      // loop invariant.
      /* v8 ignore next */
      if (!oldest) break;
      try {
        rmSync(join(this.pendingDir, oldest.filename));
      } catch (err) {
        this.logger.error(
          { err: (err as Error).message, filename: oldest.filename },
          'jobs: failed to remove overflowed pending entry',
        );
      }
      this.logger.warn(
        { jobId, droppedFireId: oldest.fireId, cap: this.cap },
        'jobs: pending buffer overflow, dropped oldest',
      );
    }
  }

  private removePending(filename: string): void {
    try {
      rmSync(join(this.pendingDir, filename));
    } catch (err) {
      this.logger.error(
        { err: (err as Error).message, filename },
        'jobs: failed to remove flushed pending entry',
      );
    }
  }

  /** Every buffered fire across all jobs, oldest first. */
  private listPending(): PendingEntry[] {
    const out: PendingEntry[] = [];
    for (const name of readdirSync(this.pendingDir)) {
      if (!name.endsWith('.jsonl')) continue;
      const path = join(this.pendingDir, name);
      let raw: string;
      try {
        raw = readFileSync(path, 'utf8');
      } catch {
        continue;
      }
      const firstLine = raw.split('\n').find((l) => l.length > 0);
      if (!firstLine) continue;
      try {
        out.push(parsePersisted(firstLine) as PendingEntry);
      } catch {
        // Malformed pending file — surface and skip.
        this.logger.warn({ filename: name }, 'jobs: malformed pending entry, skipping');
      }
    }
    out.sort((a, b) => a.createdAt - b.createdAt);
    return out;
  }

  private listPendingForJob(jobId: string): PendingEntry[] {
    return this.listPending().filter((e) => e.jobId === jobId);
  }

  /**
   * Flush every pending entry across all jobs to the host. Called on
   * `host.online` transitions; idempotent and safe to call repeatedly.
   */
  /**
   * Settle an undecided `ensure` now that its host has reported: input if the
   * chat exists (or this process already spawned it), else the spawn.
   */
  private decideEnsure(entry: PendingEntry): PendingEntry {
    const { ensureInput, ...rest } = entry;
    if (ensureInput === undefined) return entry;
    if (this.ensureSpawned.has(entry.chatId) || this.chatExists(entry.chatId)) {
      return { ...rest, event: ensureInput };
    }
    this.ensureSpawned.add(entry.chatId);
    return rest;
  }

  /**
   * Announce each host outage once, and its end once. A host is in outage while
   * any fire waiting on it is past `lateAfterMs`; further fires piling up behind
   * it add nothing. Run on the dispatcher's minute tick. Announced fires are
   * marked in the pending file so a restart does not announce the outage again.
   */
  checkLate(): void {
    if (!this.onLate) return;
    const now = this.nowMs();
    const pending = this.listPending();
    const outages = (this.outageHosts ??= new Set(
      pending.filter((e) => e.lateNotified === true).map((e) => e.hostId),
    ));
    const lateByHost = new Map<string | null, PendingEntry[]>();
    for (const entry of pending) {
      if (now - entry.createdAt <= this.lateAfterMs) continue;
      lateByHost.set(entry.hostId, [...(lateByHost.get(entry.hostId) ?? []), entry]);
    }
    for (const [hostId, late] of lateByHost) {
      for (const entry of late) {
        if (entry.lateNotified === true) continue;
        const marked = { ...entry, lateNotified: true };
        writeFileSync(join(this.pendingDir, entry.filename), `${JSON.stringify(marked)}\n`, 'utf8');
      }
      if (outages.has(hostId)) continue;
      outages.add(hostId);
      const dueAt = Math.min(...late.map((e) => e.createdAt));
      this.onLate({
        hostId,
        jobNames: [...new Set(late.map((e) => e.jobName ?? e.jobId))],
        dueAt,
        due: this.dueText(dueAt),
      });
    }
    for (const hostId of [...outages]) {
      if (lateByHost.has(hostId)) continue;
      outages.delete(hostId);
      this.onHostBack?.(hostId);
    }
  }

  private dueText(dueAt: number): string {
    // A fire must never be lost over how its lateness is worded, so a missing
    // zone is logged as an error and the time is said to be unknown.
    try {
      return spokenClock(dueAt, this.nowMs(), this.timeZone());
    } catch (err) {
      this.logger.error({ err }, 'job-dispatcher: cannot tell when a late fire was due');
      return 'an unknown time (the account time zone is not set)';
    }
  }

  /**
   * A fire released more than `lateAfterMs` after it was due says so: a spawn is
   * named "<job> — ran late (due 03:00)", a message into an existing chat leads
   * with the same note, since that chat is not the fire's to rename. A script
   * has no chat to label.
   */
  private labelIfLate(entry: PendingEntry): PendingEntry {
    if (this.nowMs() - entry.createdAt <= this.lateAfterMs) return entry;
    const due = this.dueText(entry.createdAt);
    const ev = entry.event;
    if (ev.type === 'chat.spawn_request') {
      const base = ev.name ?? entry.jobName ?? entry.jobId;
      return {
        ...entry,
        event: { ...ev, name: this.promptText('job.ran-late-name', { name: base, due }) },
      };
    }
    if (ev.type === 'chat.input') {
      return {
        ...entry,
        event: {
          ...ev,
          message: `${this.promptText('job.ran-late-note', { due })}\n\n${ev.message}`,
        },
      };
    }
    return entry;
  }

  flush(): { flushed: number } {
    if (this.hostLink.status() !== 'online') return { flushed: 0 };
    let flushed = 0;
    for (let entry of this.listPending()) {
      // Only release a fire to the host it was queued FOR. Another host
      // coming online says nothing about this one.
      if (entry.hostId !== null && !this.hostLink.isOnline(entry.hostId)) continue;
      if (entry.retryAfter !== undefined && this.nowMs() < entry.retryAfter) continue;
      // A host catching up on a backlog gets it a few at a time: each answer
      // releases the next (`take` pumps), so it is never asked for more than it
      // can answer inside the ack window.
      if (!this.hostHasRoom(entry.hostId)) continue;
      // An undecided `ensure` waits for its host's chat list, not just its link:
      // the link comes up before the chats are re-announced.
      if (entry.ensureInput !== undefined) {
        if (entry.hostId === null || !this.hostReported(entry.hostId)) continue;
        entry = this.decideEnsure(entry);
      }
      // The gate applies here too (spec/08 ## Concurrency). A host that has
      // been down all morning has a backlog, and releasing it unchecked is the
      // exact stampede the limit exists to stop — so an over-limit fire moves
      // from the host's buffer into the job's queue rather than going out.
      const limit = this.limits.get(scopeOf(entry));
      if (
        limit !== undefined &&
        (this.listQueuedForJob(scopeOf(entry)).length > 0 ||
          this.inFlightFor(scopeOf(entry)) >= limit)
      ) {
        this.enqueue({ ...entry, concurrency: limit });
        this.removePending(entry.filename);
        continue;
      }
      // A released fire settles like any other: its outcome comes from the host.
      this.send({ ...this.labelIfLate(entry), createdAt: this.nowMs() });
      this.removePending(entry.filename);
      flushed += 1;
    }
    if (flushed > 0) {
      this.logger.info({ flushed }, 'jobs: flushed pending actions on host online');
    }
    return { flushed };
  }
}
