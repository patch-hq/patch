// Pairing this phone with the server a pairing code names (spec/10 § Surface
// linking). The one path every way in takes — the scanner, a pasted code, and
// Patch Voice's `patch-voice://pair` link (src/lib/voiceLink.ts).
//
// We generate this device's Ed25519 keypair locally and POST the nonce and the
// public key to /api/auth/pair/complete; the server returns the credential we
// keep. The private key never leaves the device. Patch Voice declares
// `surface-voice-app` and a `voice:`-prefixed device id (src/lib/appVariant.ts), so
// it is a surface of its own and never merges with the phone app on the same phone.
//
// NO FALLBACK: a code that is not one, or a server that refuses it, throws.

import { parsePairingUri } from '@patch/wire';
import { api } from '../api/rest';
import { clearRoute, getRoute, setRoute } from '../config';
import { clientType } from './appVariant';
import { bootstrap, teardown } from './bootstrap';
import { saveCredential } from './credential';
import { deviceIdentity } from './deviceIdentity';
import { getOrCreateDeviceKeypair } from './deviceKey';
import { pointUpdatesAtServer } from './updateSource';
import { useUiStore } from '../stores/uiStore';
import { errorCopy } from '@patch/wire';

/** What this app sends to /api/auth/pair/complete, apart from the code's own nonce. */
export function pairingIdentity(): {
  clientType: ReturnType<typeof clientType>;
  deviceId: string;
  label: string;
} {
  const { deviceId, deviceName } = deviceIdentity();
  return { clientType: clientType(), deviceId, label: deviceName };
}

/**
 * Pair with the code `raw` and start the app on the new credential. Throws a
 * sentence when `raw` is not a Patch code or the server refuses it; the route
 * the phone had is put back then.
 */
export async function pairWithCode(raw: string): Promise<void> {
  const code = parsePairingUri(raw);
  const { publicKey: devicePublicKey } = getOrCreateDeviceKeypair();
  const identity = pairingIdentity();
  // Aim at the server the code names for the pairing call itself, and put the
  // old aim back if it does not work out.
  const before = getRoute();
  setRoute(
    code.relay
      ? { kind: 'relay', relay: code.relay }
      : { kind: 'direct', url: code.server as string },
  );
  try {
    const res = await api.pairComplete({ nonce: code.nonce, devicePublicKey, ...identity });
    saveCredential(res.credential);
    // Updates come from this server from the next launch (updateSource.ts).
    pointUpdatesAtServer();
  } catch (e) {
    if (before) setRoute(before);
    else clearRoute();
    throw e;
  }
  teardown();
  useUiStore.getState().setDiagnosticsOpen(false);
  useUiStore.getState().closeDiagnosticsBlocking();
  void bootstrap().catch((e: Error) =>
    useUiStore.getState().pushError(errorCopy.title('connectionSetupFailed'), { detail: e }),
  );
}
