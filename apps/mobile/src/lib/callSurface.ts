// This phone's place among the calls (spec/07 § A call is a record).

import { heldBy, takesCallFrom, type CallRecord } from '@patch/wire/call-model';
import { callCommands } from './callCommands';
import { decodeSurfaceClaims } from './credential';
import { useVoiceStore } from '../stores/voiceStore';

/** The id the server knows this phone by: it is in the credential, so it survives a restart. */
export function mySurfaceId(): string | null {
  return decodeSurfaceClaims()?.surfaceId ?? null;
}

/** The call this phone holds the line of. */
export function heldCall(): CallRecord | undefined {
  const me = mySurfaceId();
  return me === null ? undefined : heldBy(useVoiceStore.getState().calls, me)[0];
}

/** End the call this phone holds: asked of the host, and over here at once. */
export function endHeldCall(): void {
  const held = heldCall();
  if (held === undefined) return;
  callCommands.request({ op: 'end', callId: held.callId });
  useVoiceStore.getState().markCallEnded(held.callId, mySurfaceId());
}

/** Whether a live call stops a new one; a paused call holds no line, so a new call replaces it. */
export function callInTheWay(): boolean {
  if (heldCall()?.state === 'paused') {
    endHeldCall();
    return false;
  }
  return useVoiceStore.getState().activeSession !== null;
}

/** Whether this record takes the call this phone holds away from it: the call ended, or moved to another surface. */
export function takesMyCall(record: CallRecord): boolean {
  const me = mySurfaceId();
  return me !== null && takesCallFrom(useVoiceStore.getState().calls, record, me);
}
