// Builds that predate call records (spec/07 § A call is a record) learn of calls
// from `voice.call` / `voice.calls`, and end one with `voice.end_call_request`.
// They are told the call's id as the session id. Dropped with the minimum
// protocol that retires them.

import type { CallCommandEvent, CallRecord } from './call-model.js';
import type {
  ChatCallRequestEvent,
  ChatCallResponseEvent,
  ChatCallTimeoutEvent,
  ChatCallWinnerEvent,
  VoiceCallEvent,
  VoiceCallsEvent,
  VoiceEndCallRequestEvent,
} from './events.js';

/** What an older build counted as a call in progress: a paused call was not one. */
function listed(r: CallRecord): r is CallRecord & { surfaceId: string; surfaceKind: string } {
  return (
    r.surfaceId !== null &&
    r.surfaceKind !== null &&
    ['connecting', 'live', 'lost'].includes(r.state)
  );
}

export function legacyCall(r: CallRecord): VoiceCallEvent | null {
  if (r.surfaceId === null || r.surfaceKind === null) return null;
  return {
    type: 'voice.call',
    sessionId: r.callId,
    surfaceId: r.surfaceId,
    surfaceKind: r.surfaceKind,
    chatId: r.chatId,
    active: listed(r),
    startedAt: r.startedAt,
  };
}

export function legacyCalls(records: readonly CallRecord[]): VoiceCallsEvent {
  return {
    type: 'voice.calls',
    calls: records.filter(listed).map((r) => ({
      sessionId: r.callId,
      surfaceId: r.surfaceId,
      surfaceKind: r.surfaceKind,
      chatId: r.chatId,
      startedAt: r.startedAt,
    })),
  };
}

/** The `end` an older build's request means: it names the call by its id, or by the session it dialled. */
export function legacyEnd(
  event: VoiceEndCallRequestEvent,
  records: readonly CallRecord[],
): CallCommandEvent | null {
  const call = records.find((r) => r.callId === event.sessionId || r.sessionId === event.sessionId);
  return call === undefined
    ? null
    : { type: 'call.command', requestId: event.requestId, op: 'end', callId: call.callId };
}

/** What an older build is told of a call ringing, answered or missed: it rings on `chat.call_request`. */
export function legacyRing(
  prev: CallRecord | undefined,
  next: CallRecord,
): ChatCallRequestEvent | ChatCallWinnerEvent | ChatCallTimeoutEvent | null {
  if (next.state === 'ringing' && prev === undefined) {
    return {
      type: 'chat.call_request',
      callId: next.callId,
      chatId: next.chatId,
      ...(next.message !== undefined ? { message: next.message } : {}),
      ...(next.autoAnswer === true ? { autoAnswer: true } : {}),
    };
  }
  if (prev?.state !== 'ringing') return null;
  if (next.state === 'ended') return { type: 'chat.call_timeout', callId: next.callId };
  return next.surfaceId === null
    ? null
    : { type: 'chat.call_winner', callId: next.callId, acceptedSurfaceId: next.surfaceId };
}

/** The `accept` an older build's answer means; its decline changes nothing, as others may still answer. */
export function legacyAccept(event: ChatCallResponseEvent): CallCommandEvent | null {
  return event.response === 'accept'
    ? {
        type: 'call.command',
        requestId: `accept-${event.callId}`,
        op: 'accept',
        callId: event.callId,
      }
    : null;
}
