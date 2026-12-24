// Sign this device out (spec/14 § This surface). This surface is LINKED to the
// account, so leaving means revoking it (`POST /api/auth/revoke` with its own id)
// and pairing again. A failed revoke still clears locally and is returned, so
// what happened is visible. Shared by the phone app's Settings → Account and
// Patch Voice's Settings.

import { clearDeviceCopies, usePresenceStore } from '@patch/client';
import { api } from '../api/rest';
import { teardown } from './bootstrap';
import { clearCredential, decodeSurfaceClaims } from './credential';
import { discardPendingTranscripts } from './transcriptCache';

/** Revoke this device and forget the credential; resolves to the revoke's failure, or null. */
export async function deactivateThisDevice(): Promise<string | null> {
  const surfaceId =
    decodeSurfaceClaims()?.surfaceId ?? usePresenceStore.getState().surfaceId ?? null;
  let failure: string | null = null;
  if (surfaceId === null) {
    failure = 'this phone does not know its own surface id, so it could not be revoked';
  } else {
    try {
      await api.revoke(surfaceId);
    } catch (e) {
      failure = (e as Error).message;
    }
  }
  discardPendingTranscripts();
  clearCredential();
  clearDeviceCopies();
  teardown();
  return failure;
}
