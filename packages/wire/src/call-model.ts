// A call as one record (spec/07 § A call is a record).
//
// The host owns each call's record and broadcasts it as `call.record` on every
// change, and the whole set as `call.set` on every (re)connect. Surfaces keep no
// call state of their own: they apply the records they are sent, render from them,
// and change a call only by sending a `call.command`. Whoever holds the line owns
// the audio, and reports what it does to the host as commands, never as state.

import { askingFields } from './access/check.js';
import { sensitiveAnswerField } from './access/legacy.js';
import { z } from 'zod';
import { openEnum } from './openEnum.js';

/** `agent`: a voice agent session on the host. `direct`: speech engines on the holder's device. */
export const CallKind = z.enum(['agent', 'direct']);
export type CallKind = z.infer<typeof CallKind>;

/**
 * `ringing`: placed by an agent, held by nobody yet. `connecting`: held, with no
 * session answering yet. `lost`: held, line down, waiting to be redialled.
 * `ended` is sent once, as the call's tombstone, and then the call is gone.
 */
export const CallState = z.enum(['ringing', 'connecting', 'live', 'paused', 'lost', 'ended']);
export type CallState = z.infer<typeof CallState>;

/** Why a call paused. `held` is the phone's own hold, from Android's call UI. */
export const PauseReason = openEnum(['button', 'headphones', 'quiet', 'held']);
export type PauseReason = z.infer<typeof PauseReason>;

export const CallRecord = z
  .object({
    callId: z.string().min(1),
    kind: CallKind,
    chatId: z.string().min(1),
    state: CallState,
    /** Set while `paused`. */
    pauseReason: PauseReason.optional(),
    /** Set on `ended`: why. */
    endReason: z.string().min(1).optional(),
    /** Set while `ringing`: what the agent said it was calling about. */
    message: z.string().optional(),
    /** Set while `ringing`: the phone answers on its own, and nothing else rings. */
    autoAnswer: z.boolean().optional(),
    /** The surface holding the line; null while `ringing`. */
    surfaceId: z.string().min(1).nullable(),
    surfaceKind: z.string().min(1).nullable(),
    /** The host's audio session now carrying an agent call; null with none open, and always for a direct call. */
    sessionId: z.string().min(1).nullable(),
    startedAt: z.number().int().nonnegative(),
    /**
     * A direct call moved to another device: where the device it moved from would
     * have carried on reading (message `seq` from `offset`, the start of the
     * sentence it was saying). The new device starts there.
     */
    readFrom: z
      .object({
        seq: z.number().int().nonnegative(),
        offset: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
    /** When the line was lost, while `lost`: the resume window runs from it. */
    lostAt: z.number().int().nonnegative().optional(),
    /** Bumps on every change; the newest wins. */
    rev: z.number().int().nonnegative(),
  })
  .strict();
export type CallRecord = z.infer<typeof CallRecord>;

/** Host → server → surfaces: one call changed. */
export const CallRecordEvent = z
  .object({ type: z.literal('call.record'), record: CallRecord })
  .strict();
export type CallRecordEvent = z.infer<typeof CallRecordEvent>;

/**
 * Every call. From a host (`hostId` set) it is every call that host holds, sent on
 * each link (re)connect; from the server it is every call on the account, sent on
 * connect and whenever a host's set is replaced or dropped. A receiver replaces
 * its whole set with it.
 */
export const CallSetEvent = z
  .object({
    type: z.literal('call.set'),
    hostId: z.string().min(1).optional(),
    records: z.array(CallRecord),
  })
  .strict();
export type CallSetEvent = z.infer<typeof CallSetEvent>;

export const CallOp = z.enum(['start', 'end', 'move', 'pause', 'resume', 'accept']);
export type CallOp = z.infer<typeof CallOp>;

/**
 * Surface → server → the chat's host. `requestId` makes a redelivery the same
 * request. The server stamps `surfaceId` and `surfaceKind` with the sender's own,
 * so the host never takes them from a surface: `start`, `move` and `accept` put
 * the call on that surface.
 *
 * - `start`: `chatId` and `kind`. On a chat that has a call, it moves that call.
 * - `end`, `move`, `resume`, `accept`: `callId`.
 * - `move` with a `chatId` also carries the call on to that chat: a call the sender holds moves chats
 *   where it is; a call another surface holds moves here and to that chat in one step. A host that
 *   predates `chatId` on a move only moves the call here.
 * - `pause`: `callId` and `pauseReason`.
 */
export const CallCommandEvent = z
  .object({
    type: z.literal('call.command'),
    requestId: z.string().min(1),
    op: CallOp,
    callId: z.string().min(1).optional(),
    chatId: z.string().min(1).optional(),
    surfaceId: z.string().min(1).optional(),
    surfaceKind: z.string().min(1).optional(),
    kind: CallKind.optional(),
    pauseReason: PauseReason.optional(),
  })
  .strict();
export type CallCommandEvent = z.infer<typeof CallCommandEvent>;

/** Server → the surface that sent it: the command reached the host's link, so stop resending it. */
export const CallAckEvent = z
  .object({ type: z.literal('call.ack'), requestId: z.string().min(1) })
  .strict();
export type CallAckEvent = z.infer<typeof CallAckEvent>;

/** Server → host: a surface has no connection left, so the calls it holds have lost their line. */
export const CallSurfaceGoneEvent = z
  .object({ type: z.literal('call.surface_gone'), surfaceId: z.string().min(1) })
  .strict();
export type CallSurfaceGoneEvent = z.infer<typeof CallSurfaceGoneEvent>;

const Refused = z.object({ code: z.string().min(1), message: z.string().min(1) }).strict();

/**
 * Host → server: an agent or a voice asked for the call to go to another chat (spec/07 § Switching a
 * call's chat). The server finds both hosts and answers once the target's host has taken the call.
 */
export const PatchCallSwitchEvent = z
  .object({
    type: z.literal('patch.call_switch'),
    requestId: z.string().min(1),
    sourceChatId: z.string().min(1),
    /** The chat whose call moves. */
    fromChatId: z.string().min(1),
    targetChatId: z.string().min(1),
    /** A note for the target chat's agent. */
    message: z.string().min(1).optional(),
    /** The user asked by voice, on the call; set by the host's voice session alone. */
    spoken: z.literal(true).optional(),
    ...askingFields,
  })
  .strict();
export type PatchCallSwitchEvent = z.infer<typeof PatchCallSwitchEvent>;

/** `ok` with no `callId`: no call is open on `fromChatId`. */
export const PatchCallSwitchResponseEvent = z
  .object({
    type: z.literal('patch.call_switch.response'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    callId: z.string().min(1).optional(),
    error: Refused.optional(),
    ...sensitiveAnswerField,
  })
  .strict();
export type PatchCallSwitchResponseEvent = z.infer<typeof PatchCallSwitchResponseEvent>;

/**
 * Host → server → the host running the call: end the call on `targetChatId`, play a clip into it, or
 * say something in the call the user is on, for an agent whose own chat may be on another host.
 */
export const PatchCallActionEvent = z
  .object({
    type: z.literal('patch.call_action'),
    requestId: z.string().min(1),
    sourceChatId: z.string().min(1),
    targetChatId: z.string().min(1),
    action: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('end'), goodbye: z.string().min(1).optional() }).strict(),
      /** 24 kHz mono PCM16, base64. */
      z.object({ kind: z.literal('play'), pcm24: z.string().min(1) }).strict(),
      /** Into whichever voice agent call the user is on, on any chat. */
      z.object({ kind: z.literal('say'), text: z.string().min(1) }).strict(),
    ]),
    ...askingFields,
  })
  .strict();
export type PatchCallActionEvent = z.infer<typeof PatchCallActionEvent>;

export const PatchCallActionResponseEvent = z
  .object({
    type: z.literal('patch.call_action.response'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    /** `end`: `ended` or `no_call`. `play`: `played`, `cut_off` or `no_call`. `say`: `said` or `no_call`. */
    outcome: z.string().min(1).optional(),
    error: Refused.optional(),
    ...sensitiveAnswerField,
  })
  .strict();
export type PatchCallActionResponseEvent = z.infer<typeof PatchCallActionResponseEvent>;

/**
 * Server → the target chat's host: run this call on `chatId` from now on. The host may be the one
 * running it already, which keeps its live session. `holder` is a surface taking the call as it moves.
 */
export const CallTakeEvent = z
  .object({
    type: z.literal('call.take'),
    requestId: z.string().min(1),
    /** The call as the server last knew it. */
    record: CallRecord,
    chatId: z.string().min(1),
    /** What the chat it left is called, for the arriving chat's line. */
    fromName: z.string().min(1),
    /** What the target chat is called, for the line in the chat it left. */
    toName: z.string().min(1),
    message: z.string().min(1).optional(),
    /** The note is from a restricted chat. */
    restricted: z.literal(true).optional(),
    holder: z
      .object({ surfaceId: z.string().min(1), surfaceKind: z.string().min(1) })
      .strict()
      .optional(),
  })
  .strict();
export type CallTakeEvent = z.infer<typeof CallTakeEvent>;

/** The target host's answer: the call's record as it now holds it, or why it cannot run it. */
export const CallTakeResponseEvent = z
  .object({
    type: z.literal('call.take.response'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    record: CallRecord.optional(),
    error: Refused.optional(),
  })
  .strict();
export type CallTakeResponseEvent = z.infer<typeof CallTakeResponseEvent>;

/** Server → the host a call has left: another host runs it. Sent again whenever that host still states the call. */
export const CallReleaseEvent = z
  .object({
    type: z.literal('call.release'),
    callId: z.string().min(1),
    toName: z.string().min(1),
    /** The host took the call and the move was then given up: the call never came to it. */
    abandoned: z.boolean().optional(),
  })
  .strict();
export type CallReleaseEvent = z.infer<typeof CallReleaseEvent>;

/** Server → the surface that asked for a call to go to a chat: it cannot, and why. The call is where it was. */
export const CallRefusedEvent = z
  .object({
    type: z.literal('call.refused'),
    callId: z.string().min(1),
    chatId: z.string().min(1),
    message: z.string().min(1),
  })
  .strict();
export type CallRefusedEvent = z.infer<typeof CallRefusedEvent>;

/** The states a call can move to from each state. */
const NEXT: Readonly<Record<CallState, readonly CallState[]>> = {
  ringing: ['connecting', 'ended'],
  connecting: ['live', 'paused', 'lost', 'ended'],
  live: ['connecting', 'paused', 'lost', 'ended'],
  paused: ['connecting', 'lost', 'ended'],
  lost: ['connecting', 'live', 'paused', 'ended'],
  ended: [],
};

export function canTransition(from: CallState, to: CallState): boolean {
  return NEXT[from].includes(to);
}

/** The calls a surface knows of, and the newest rev at which each ended call was last seen. */
export interface CallSet {
  readonly calls: Readonly<Record<string, CallRecord>>;
  readonly ended: Readonly<Record<string, number>>;
}

export const EMPTY_CALL_SET: CallSet = { calls: {}, ended: {} };

/** How many ended calls are remembered, so a late record of one cannot bring it back. */
const ENDED_KEPT = 100;

/** Apply one record: the newest rev wins, and `ended` removes the call. */
export function applyCallRecord(set: CallSet, record: CallRecord): CallSet {
  const known = set.calls[record.callId]?.rev ?? set.ended[record.callId] ?? -1;
  if (record.rev <= known) return set;
  const { [record.callId]: _gone, ...calls } = set.calls;
  if (record.state !== 'ended')
    return { calls: { ...calls, [record.callId]: record }, ended: set.ended };
  const ended = Object.entries({ ...set.ended, [record.callId]: record.rev }).slice(-ENDED_KEPT);
  return { calls, ended: Object.fromEntries(ended) };
}

/** Replace the set with `records`; a call that ended since is not brought back. */
export function replaceCallSet(set: CallSet, records: readonly CallRecord[]): CallSet {
  return records.reduce(applyCallRecord, { calls: {}, ended: set.ended });
}

/** The call on `chatId`, if one is up. */
export function callOnChat(set: CallSet, chatId: string): CallRecord | undefined {
  return Object.values(set.calls).find((r) => r.chatId === chatId);
}

/** The call's line is up or being brought back: a restart now would cut it. Paused and ringing calls have none. */
export function lineUp(r: CallRecord): boolean {
  return r.state === 'connecting' || r.state === 'live' || r.state === 'lost';
}

/** The calls `surfaceId` holds the line of. */
export function heldBy(set: CallSet, surfaceId: string): CallRecord[] {
  return Object.values(set.calls).filter((r) => r.surfaceId === surfaceId);
}

/** Whether `record` takes a call `surfaceId` holds away from it: the call ended, or moved to another surface. */
export function takesCallFrom(set: CallSet, record: CallRecord, surfaceId: string): boolean {
  return (
    heldBy(set, surfaceId).some((r) => r.callId === record.callId) &&
    (record.state === 'ended' || (record.surfaceId !== null && record.surfaceId !== surfaceId))
  );
}

/** Whether a call is up on `chatId`: on a line, not only ringing. */
export function callUpOnChat(set: CallSet, chatId: string): boolean {
  const there = callOnChat(set, chatId);
  return there !== undefined && there.state !== 'ringing';
}

/** The calls other surfaces hold, which `surfaceId` may move to itself. */
export function remoteCallsOf(set: CallSet, surfaceId: string | null): CallRecord[] {
  return Object.values(set.calls).filter((r) => r.surfaceId !== null && r.surfaceId !== surfaceId);
}

/** How long an agent's call rings before it is missed: about as long as a phone does. */
export const CALL_RING_MS = 30_000;

/** The surfaces that ring for an agent's call; a call to be answered on its own goes to the phone only. */
const RINGERS: readonly string[] = ['mobile', 'desktop'];

/** The calls ringing on a surface of `surfaceKind`, for it to accept. */
export function ringingFor(set: CallSet, surfaceKind: string): CallRecord[] {
  return Object.values(set.calls).filter(
    (r) =>
      r.state === 'ringing' &&
      (r.autoAnswer === true ? surfaceKind === 'mobile' : RINGERS.includes(surfaceKind)),
  );
}

/**
 * The calls that moved to another chat since `known` (call id to chat) was last updated, which
 * this updates. A call first seen, or ended, is not a move.
 */
export function trackSwitches(
  known: Map<string, string>,
  set: CallSet,
): Array<{ callId: string; from: string; to: string; surfaceId: string | null }> {
  const moved: Array<{ callId: string; from: string; to: string; surfaceId: string | null }> = [];
  const live = new Set<string>();
  for (const record of Object.values(set.calls)) {
    if (record.state === 'ended') continue;
    live.add(record.callId);
    const from = known.get(record.callId);
    if (from !== undefined && from !== record.chatId) {
      moved.push({ callId: record.callId, from, to: record.chatId, surfaceId: record.surfaceId });
    }
    known.set(record.callId, record.chatId);
  }
  for (const id of [...known.keys()]) if (!live.has(id)) known.delete(id);
  return moved;
}

/**
 * What a surface kind is called to a person, with no article: the one place
 * the name of a device is decided, so every surface, notification and call
 * line agrees (a call moved to the desktop app is never "the browser").
 * Null for a kind with no name of its own.
 */
export function surfaceKindName(surfaceKind: string | null | undefined): string | null {
  switch (surfaceKind) {
    case 'mobile':
      return 'phone';
    case 'desktop':
      return 'desktop app';
    case 'web':
      return 'browser';
    case 'voice-app':
      return 'Patch Voice';
    default:
      return null;
  }
}

/** `surfaceKindName` with "the" in front ("the phone"), or "another device" for an unnamed kind. */
export function theSurface(surfaceKind: string | null | undefined): string {
  const name = surfaceKindName(surfaceKind);
  if (name === null) return 'another device';
  return name === 'Patch Voice' ? name : `the ${name}`;
}
