// An agent's call ringing (spec/07 § A call is a record): the host's records say
// which calls ring, and this surface shows the one it rings for. Declining is this
// surface's own: the call keeps ringing elsewhere until it is answered or missed.

import { ringingFor } from '@patch/wire/call-model';
import { decodeSurfaceClaims } from './credential.js';
import { useVoiceStore } from '../stores/voiceStore.js';

const declined = new Set<string>();

/** Make the incoming call this surface's view of the records. True when a new call has just started ringing. */
export function syncIncoming(): boolean {
  const { calls, incomingCall, setIncoming } = useVoiceStore.getState();
  for (const id of declined) if (calls.calls[id] === undefined) declined.delete(id);
  const kind = decodeSurfaceClaims()?.surfaceKind;
  const ring =
    kind === undefined ? undefined : ringingFor(calls, kind).find((r) => !declined.has(r.callId));
  if (ring?.callId === incomingCall?.callId) return false;
  setIncoming(
    ring === undefined
      ? null
      : { callId: ring.callId, chatId: ring.chatId, message: ring.message, receivedAt: Date.now() },
  );
  return ring !== undefined;
}

export function declineIncoming(callId: string): void {
  declined.add(callId);
  syncIncoming();
}
