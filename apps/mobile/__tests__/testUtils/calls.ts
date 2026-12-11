import { vi } from 'vitest';
import { standInAnswer } from '@patch/wire/call-stand-in';
import { EMPTY_CALL_SET, type CallRecord } from '@patch/wire/call-model';
import { callCommands } from '../../src/lib/callCommands';
import { saveCredential } from '../../src/lib/credential';
import { useVoiceStore } from '../../src/stores/voiceStore';

export const SELF = 'test-self';

/** Sign this phone in as `SELF`, so records held by it are its own call. */
export function signInAsSelf(): void {
  const payload = btoa(JSON.stringify({ sub: 'acc1', surface_id: SELF, surface_kind: 'mobile' }));
  saveCredential(`h.${payload}.s`);
}

export function callRecord(chatId: string, over: Partial<CallRecord> = {}): CallRecord {
  return {
    callId: `call-${chatId}`,
    kind: 'agent',
    chatId,
    state: 'live',
    surfaceId: SELF,
    surfaceKind: 'mobile',
    sessionId: null,
    startedAt: 1,
    rev: 1,
    ...over,
  };
}

/** A call this phone holds, as the host would have recorded it. */
export function seedCall(chatId: string, over: Partial<CallRecord> = {}): CallRecord {
  signInAsSelf();
  const record = callRecord(chatId, over);
  useVoiceStore.getState().applyCallRecord(record, SELF);
  return record;
}

export function clearCalls(): void {
  useVoiceStore.setState({
    calls: EMPTY_CALL_SET,
    activeSession: null,
    callDirect: null,
    callVideo: null,
    callError: null,
  });
}

/** The host's next record of a call this phone holds. */
export function reviseCall(record: CallRecord, over: Partial<CallRecord>): CallRecord {
  const next = { ...record, ...over, rev: record.rev + 1 };
  useVoiceStore.getState().applyCallRecord(next, SELF);
  return next;
}

let rev = 100;

/**
 * Stand in for the host: each command this phone sends is answered with the
 * record the host would broadcast.
 */
export function fakeHost(): { mockRestore: () => void } {
  signInAsSelf();
  return vi.spyOn(callCommands, 'request').mockImplementation((request) => {
    const store = useVoiceStore.getState();
    const answer = standInAnswer(request, store.calls, {
      surfaceId: SELF,
      surfaceKind: 'mobile',
      newCallId: `call-${request.chatId}-${rev + 1}`,
      now: Date.now(),
    });
    if (answer !== null) store.applyCallRecord({ ...answer, rev: ++rev }, SELF);
  });
}
