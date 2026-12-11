// A call's host, stood in for where there is none (unit tests, the dev harness):
// the record the host would broadcast in answer to a command a surface sent.

import type { CallRequest } from './call-command.js';
import type { CallRecord, CallSet } from './call-model.js';

export interface StandIn {
  surfaceId: string;
  surfaceKind: string;
  /** The id a call the surface starts is given. */
  newCallId: string;
  now: number;
}

/** The record the command leads to, or null when the host has nothing to say (the call is already over). */
export function standInAnswer(
  request: CallRequest,
  calls: CallSet,
  me: StandIn,
): Omit<CallRecord, 'rev'> | null {
  if (request.op === 'start') {
    return {
      callId: me.newCallId,
      kind: request.kind ?? 'agent',
      chatId: request.chatId ?? '',
      state: 'connecting',
      surfaceId: me.surfaceId,
      surfaceKind: me.surfaceKind,
      sessionId: null,
      startedAt: me.now,
    };
  }
  const record = calls.calls[request.callId ?? ''];
  if (record === undefined) return null;
  switch (request.op) {
    case 'end':
      return { ...record, state: 'ended' };
    case 'pause':
      return { ...record, state: 'paused', pauseReason: request.pauseReason ?? 'button' };
    case 'resume':
      return { ...record, state: 'connecting' };
    default:
      return {
        ...record,
        surfaceId: me.surfaceId,
        surfaceKind: me.surfaceKind,
        state: record.state === 'paused' ? 'paused' : 'connecting',
      };
  }
}
