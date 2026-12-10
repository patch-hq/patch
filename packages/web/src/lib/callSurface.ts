// This surface's place among the calls (spec/07 § A call is a record).

import { heldBy, takesCallFrom, type CallRecord } from '@patch/wire/call-model';
import { callCommands } from './callCommands.js';
import { decodeSurfaceClaims } from './credential.js';
import { useVoiceStore } from '../stores/voiceStore.js';

/** The id the server knows this surface by: it is in the credential, so it survives a reload and a restart. */
export function mySurfaceId(): string | null {
  return decodeSurfaceClaims()?.surfaceId ?? null;
}

/** The call this surface holds the line of. */
export function heldCall(): CallRecord | undefined {
  const me = mySurfaceId();
  return me === null ? undefined : heldBy(useVoiceStore.getState().calls, me)[0];
}

/** End the call this surface holds: asked of the host, and over here at once. */
export function endHeldCall(): void {
  const held = heldCall();
  if (held === undefined) return;
  callCommands.request({ op: 'end', callId: held.callId });
  useVoiceStore.getState().markCallEnded(held.callId, mySurfaceId());
}

/** Whether this record takes the call this surface holds away from it: the call ended, or moved to another surface. */
export function takesMyCall(record: CallRecord): boolean {
  const me = mySurfaceId();
  return me !== null && takesCallFrom(useVoiceStore.getState().calls, record, me);
}
