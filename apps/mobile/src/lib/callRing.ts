// An agent's call ringing (spec/07 § A call is a record): the host's records say
// which calls ring, and this phone shows the one it rings for. Declining is this
// phone's own: the call keeps ringing elsewhere until it is answered or missed.

import { ringingFor } from '@patch/wire/call-model';
import { useVoiceStore } from '../stores/voiceStore';

const declined = new Set<string>();

/** Make the incoming call this phone's view of the records: the first that rings for it, not declined here. */
export function syncIncoming(): void {
  const { calls, incomingCall, setIncoming } = useVoiceStore.getState();
  for (const id of declined) if (calls.calls[id] === undefined) declined.delete(id);
  const ring = ringingFor(calls, 'mobile').find((r) => !declined.has(r.callId));
  if (ring?.callId === incomingCall?.callId) return;
  setIncoming(
    ring === undefined
      ? null
      : {
          callId: ring.callId,
          chatId: ring.chatId,
          message: ring.message,
          receivedAt: Date.now(),
          ...(ring.autoAnswer === true ? { autoAnswer: true } : {}),
        },
  );
}

export function declineIncoming(callId: string): void {
  declined.add(callId);
  syncIncoming();
}
