import { EMPTY_CALL_SET, type CallRecord } from '@patch/wire/call-model';
import { vi } from 'vitest';
import { callCommands } from '../../lib/callCommands.js';
import { saveCredential } from '../../lib/credential.js';
import { useVoiceStore } from '../../stores/voiceStore.js';

export const SELF = 'test-self';

/** Sign this page in as `SELF`, so records held by it are this surface's call. */
export function signInAsSelf(): void {
  const payload = btoa(JSON.stringify({ surface_id: SELF, surface_kind: 'web' }));
  saveCredential(`h.${payload}.s`);
}

export function callRecord(chatId: string, over: Partial<CallRecord> = {}): CallRecord {
  return {
    callId: `call-${chatId}`,
    kind: 'agent',
    chatId,
    state: 'live',
    surfaceId: SELF,
    surfaceKind: 'web',
    sessionId: null,
    startedAt: 1,
    rev: 1,
    ...over,
  };
}

/** A call this surface holds, as the host would have recorded it. A `direct` setup makes it a direct call. */
export function seedCall(
  chatId: string,
  over: Partial<CallRecord> = {},
  direct?: { setup: string },
): CallRecord {
  signInAsSelf();
  if (direct !== undefined) useVoiceStore.getState().setIntent({ mode: 'call', direct });
  const record = callRecord(chatId, over);
  useVoiceStore.getState().applyCallRecord(record, SELF);
  return record;
}

export function clearCalls(): void {
  useVoiceStore.setState({ calls: EMPTY_CALL_SET, call: null, intent: null });
}

let rev = 100;

/**
 * Stand in for the host: each command this surface sends is answered with the
 * record the host would broadcast. Restore with `vi.restoreAllMocks()`.
 */
export function fakeHost(): { mockRestore: () => void } {
  signInAsSelf();
  const store = (): ReturnType<typeof useVoiceStore.getState> => useVoiceStore.getState();
  const held = (callId?: string): CallRecord | undefined =>
    Object.values(store().calls.calls).find((r) => r.callId === callId);
  return vi.spyOn(callCommands, 'request').mockImplementation((request) => {
    const apply = (record: CallRecord): void =>
      store().applyCallRecord({ ...record, rev: ++rev }, SELF);
    if (request.op === 'start') {
      apply(
        callRecord(request.chatId ?? '', {
          callId: `call-${request.chatId}-${rev + 1}`,
          state: 'connecting',
          kind: request.kind ?? 'agent',
          startedAt: Date.now(),
        }),
      );
      return;
    }
    const record = held(request.callId);
    if (record === undefined) return;
    if (request.op === 'end') apply({ ...record, state: 'ended' });
    else if (request.op === 'pause')
      apply({ ...record, state: 'paused', pauseReason: request.pauseReason ?? 'button' });
    else if (request.op === 'resume') apply({ ...record, state: 'connecting' });
  });
}

/** The host's next record of a call this surface holds. */
export function reviseCall(record: CallRecord, over: Partial<CallRecord>): CallRecord {
  const next = { ...record, ...over, rev: record.rev + 1 };
  useVoiceStore.getState().applyCallRecord(next, SELF);
  return next;
}
