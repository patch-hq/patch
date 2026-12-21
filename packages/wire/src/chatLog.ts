// A chat's own history log (spec/04 § History): `~/.patch/chats/<chatId>/events.jsonl`,
// append-only, one `LogRecord` per line. Patch keeps it independently of any
// agent harness, so a harness pruning or rotating its own session files costs
// context, never history.
//
// Every durable wire event is stored exactly as it was emitted live. The other
// record kinds carry what a replay or a harness switch needs that no wire
// event says: where turns and sessions begin and end, which permission was
// asked and how it was answered, and the model's thinking.

import { z } from 'zod';
import {
  ChatArtifactEvent,
  ChatToolRunSummaryEvent,
  ChatVoiceHandoffEvent,
  ChatErrorCode,
  ProviderError,
  ChatMessageEvent,
  ChatNoteEvent,
  ChatToolCallEvent,
  ChatToolResultEvent,
  NativeRef,
  RecordedHarnessId,
  PermissionDecision,
  PermissionMode,
  StoppedBy,
  TurnOrigin,
  TurnOutcome,
} from './events.js';

export const CHAT_LOG_VERSION = 1;

/**
 * A tool result (or one block of one) too large to keep inline, stored
 * content-addressed at `~/.patch/blobs/sha256/<ab>/<rest>` and replaced here by
 * this reference. `preview` is the start of its text, so a reader that never
 * opens the blob still has something to show.
 *
 * Replay sends the REFERENCE, never the body: tool output is 85-99% of a long
 * chat's bytes (one measured chat ships 23 MB to draw 150 KB of conversation)
 * and every one of those rows draws collapsed. A surface fetches the body from
 * `GET /api/chats/:chatId/blob/:sha` when the row is actually opened. The sha
 * IS the content, so that response is immutable and cached for good — which is
 * also why reopening a chat, or restarting the app, never refetches one.
 */
export const BlobRef = z
  .object({
    $blob: z.string().regex(/^[0-9a-f]{64}$/),
    bytes: z.number().int().nonnegative(),
    mime: z.string().min(1).optional(),
    preview: z.string(),
    /**
     * Pixel size, for an image blob whose header we could read. The surface
     * reserves exactly this box before the bytes arrive, so an image loading
     * in cannot shove the transcript around under the reader. Absent when the
     * blob is not an image, or its header was not one we parse.
     */
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
  })
  .strict();
export type BlobRef = z.infer<typeof BlobRef>;

/** The wire events that are history: what a chat shows and must still show on reload. */
export const LoggedEvent = z.discriminatedUnion('type', [
  ChatMessageEvent,
  ChatNoteEvent,
  ChatToolCallEvent,
  ChatToolResultEvent,
  ChatArtifactEvent,
  ChatToolRunSummaryEvent,
  ChatVoiceHandoffEvent,
]);
export type LoggedEvent = z.infer<typeof LoggedEvent>;
export const LOGGED_EVENT_TYPES: ReadonlySet<LoggedEvent['type']> = new Set([
  'chat.message',
  'chat.note',
  'chat.tool_call',
  'chat.tool_result',
  'chat.artifact',
  'chat.tool_run_summary',
  'chat.voice_handoff',
]);

export const SessionReason = z.enum([
  'start',
  'fork',
  'rotate',
  'clear',
  'compact',
  'switch',
  'reseed',
]);
export type SessionReason = z.infer<typeof SessionReason>;

export const PermissionDecisionBy = z.enum(['user', 'expiry', 'cancelled']);
export type PermissionDecisionBy = z.infer<typeof PermissionDecisionBy>;

export const LogRecordBody = z.discriminatedUnion('k', [
  z.object({ k: z.literal('event'), event: LoggedEvent }).strict(),
  z
    .object({
      k: z.literal('turn.start'),
      harness: RecordedHarnessId,
      /** Null when the chat names no model (the harness's own default ran). */
      model: z.string().min(1).nullable(),
      sessionId: z.string().min(1).optional(),
      origin: TurnOrigin,
      localId: z.string().min(1).optional(),
      retryOfSeq: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z
    .object({
      k: z.literal('turn.end'),
      outcome: TurnOutcome,
      /** On a `stopped` outcome: who ended it (a newer message counts as `other`). Absent from an older host: `user`. */
      stoppedBy: StoppedBy.optional(),
      error: z
        .object({ code: ChatErrorCode, message: z.string(), provider: ProviderError.optional() })
        .strict()
        .optional(),
      usage: z.record(z.unknown()).optional(),
    })
    .strict(),
  z
    .object({
      k: z.literal('session'),
      harness: RecordedHarnessId,
      model: z.string().min(1).nullable(),
      sessionId: z.string().min(1),
      reason: SessionReason,
      /** What the new session was started from — a fork point, a seeded history. */
      seed: z.record(z.unknown()).optional(),
    })
    .strict(),
  /**
   * spec/04 § Handoff budget — written after the target's first reply to a
   * budgeted handoff: the reply arrived, the input tokens it reported against
   * what the host estimated (`flagged` when more than 2x apart), and a hash of
   * the instruction as delivered.
   */
  z
    .object({
      k: z.literal('handoff.verified'),
      key: z.string().min(1),
      replyReceived: z.literal(true),
      estimatedTokens: z.number().int().nonnegative(),
      reportedInputTokens: z.number().int().nonnegative().nullable(),
      flagged: z.boolean(),
      instructionHash: z.string().length(64),
    })
    .strict(),
  z
    .object({
      k: z.literal('permission.request'),
      requestId: z.string().min(1),
      tool: z.string().min(1),
      args: z.unknown(),
      description: z.string().optional(),
      expiresAt: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z
    .object({
      k: z.literal('permission.decision'),
      requestId: z.string().min(1),
      decision: PermissionDecision,
      by: PermissionDecisionBy,
      editedInput: z.record(z.unknown()).optional(),
    })
    .strict(),
  z
    .object({
      k: z.literal('permission.mode'),
      mode: PermissionMode,
      automatic: z.literal(true).optional(),
    })
    .strict(),
  z.object({ k: z.literal('thinking'), text: z.string() }).strict(),
  /** A seq handed out before its record exists (a streamed reply, a live-only error). */
  z.object({ k: z.literal('seq.reserve') }).strict(),
  z
    .object({
      k: z.literal('import'),
      harness: RecordedHarnessId,
      sessionId: z.string().min(1),
      records: z.number().int().nonnegative(),
    })
    .strict(),
  /** First record of every log. Not strict: records already on disk carry a `legacyUpTo` that is ignored. */
  z.object({ k: z.literal('log.start') }),
]);
export type LogRecordBody = z.infer<typeof LogRecordBody>;

export const LogRecord = z
  .object({
    v: z.literal(CHAT_LOG_VERSION),
    /**
     * An event's own seq on `event`, `permission.request` and `seq.reserve`
     * records; on every other kind, the highest seq allocated when it was
     * written (-1 before the first).
     */
    seq: z.number().int().min(-1),
    at: z.number().int().nonnegative(),
    branchId: z.string().min(1),
    turnId: z.string().min(1).optional(),
    nativeRef: NativeRef.optional(),
    rec: LogRecordBody,
  })
  .strict();
export type LogRecord = z.infer<typeof LogRecord>;

/**
 * The events a host sends through its outbox (spec/01 § Host outbox): what the
 * chat's record keeps, numbered in the chat (`seq` 0 or above) and not addressed
 * to one surface, and the chat's turn boundaries (placed at the chat's highest
 * seq, -1 before its first entry), and the host-wide facts in
 * `HOST_OUTBOX_EVENT_TYPES`. Everything else is live-only and is not resent.
 */
export function isOutboxEvent(event: { type: string }): boolean {
  if (HOST_OUTBOX_EVENT_TYPES.has(event.type)) return true;
  if (!OUTBOX_EVENT_TYPES.has(event.type)) return false;
  const { chatId, seq, forSurfaceId } = event as {
    chatId?: unknown;
    seq?: unknown;
    forSurfaceId?: unknown;
  };
  const lowest = TURN_BOUNDARY_TYPES.has(event.type) ? -1 : 0;
  return (
    typeof chatId === 'string' &&
    typeof seq === 'number' &&
    seq >= lowest &&
    forSurfaceId === undefined
  );
}

/**
 * What the server keeps that is not an entry of a listed chat — host-wide facts,
 * and a subagent's entries wrapped with their parent — sent through the outbox
 * so a dropped link or a restart loses none of them.
 */
export const HOST_OUTBOX_EVENT_TYPES: ReadonlySet<string> = new Set([
  'host.delegate_entry',
  // What an earlier host kept to itself, handed to the account once.
  'host.handoff',
  // What a run on a Bedrock account cost: lost, the cap would let turns past it.
  'host.account_spend',
]);

/**
 * What the server sends a host through its inbox (spec/01 § Host inbox): what a
 * person said or decided that must reach the chat's host however long it takes — a
 * message (or an edit or side thread, which is one), the answer to a question or approval the chat is waiting on, a change
 * to the chat's own state (archive, snooze, pin, hide, track, model, account,
 * settings) — and the notice that replaced a message that expired. Written to the
 * server's disk and numbered before the surface is told it was accepted. Every
 * other frame to a host is a live request or control (stop, a queue operation, an
 * RPC) that is sent now or not at all: a stale one delivered hours later would act
 * on something the person is no longer looking at.
 */
export const HOST_INBOX_EVENT_TYPES: ReadonlySet<string> = new Set([
  'chat.input',
  'chat.spawn_request',
  'chat.permission_response',
  'chat.fork_request',
  'chat.side_request',
  'chat.archive_request',
  'chat.delete_request',
  'chat.snooze_request',
  'chat.snooze_back_clear_request',
  'chat.pin_request',
  'chat.hide_request',
  'chat.ask_done_request',
  'chat.report_seen_request',
  'chat.settings',
  'chat.model_request',
  'chat.account_request',
  'chat.branch_switch_request',
  'chat.branch_rename_request',
  'chat.held_input_expired',
]);

/**
 * The chat fields only a person changes, and the inbox request that changes each (spec/01 § Host inbox). The
 * server applies the request to its row at once; a host's `chat.state` carries the field only once the host has
 * applied the request.
 */
export const PERSON_CHANGE_FIELD = {
  'chat.archive_request': 'status',
  'chat.delete_request': 'status',
  'chat.pin_request': 'pinned',
  'chat.snooze_request': 'snoozedUntil',
  'chat.hide_request': 'hidden',
} as const;

export type PersonField = (typeof PERSON_CHANGE_FIELD)[keyof typeof PERSON_CHANGE_FIELD];

export function personFieldOf(event: { type: string }): PersonField | undefined {
  return (PERSON_CHANGE_FIELD as Record<string, PersonField>)[event.type];
}

export function isInboxEvent(event: { type: string }): boolean {
  return HOST_INBOX_EVENT_TYPES.has(event.type);
}

/** The turn boundaries a host reports (spec/01 § Chat record). */
export const TURN_BOUNDARY_TYPES: ReadonlySet<string> = new Set([
  'chat.turn_started',
  'chat.turn_ended',
]);

const OUTBOX_EVENT_TYPES: ReadonlySet<string> = new Set([
  ...LOGGED_EVENT_TYPES,
  ...TURN_BOUNDARY_TYPES,
  'chat.provider_context',
  // What the agent was handed: written only when it changes, so one lost to a dropped link would
  // never be sent again. The host's outbox keeps it until the server has it.
  'chat.context',
  'chat.judge_ruling',
  'chat.error',
]);
