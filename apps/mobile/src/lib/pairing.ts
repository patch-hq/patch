// Pairing this phone with the server a pairing code names (spec/10 § Surface
// linking). The one path every way in takes — the scanner, a pasted code, and
// the code the phone app hands to Patch Voice (src/lib/voiceHandover.ts).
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
import { routeOf } from '../config';
import { clientType } from './appVariant';
import { bootstrap, teardown } from './bootstrap';
import { pairCredential } from './accountData';
import { deviceIdentity } from './deviceIdentity';
import { getOrCreateDeviceKeypair } from './deviceKey';
import { serverAt } from './relayTransport';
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
 * sentence when `raw` is not a Patch code or the server refuses it. Until the new
 * server has answered, the phone stays with the one it had, whose credential the
 * new one is never sent.
 */
export async function pairWithCode(raw: string): Promise<void> {
  const code = parsePairingUri(raw);
  const { publicKey: devicePublicKey } = getOrCreateDeviceKeypair();
  const identity = pairingIdentity();
  const route = routeOf(code);
  const server = serverAt(route);
  try {
    const body = { nonce: code.nonce, devicePublicKey, ...identity };
    const { credential } = await api.pairComplete(body, server);
    await pairCredential(credential, route);
  } finally {
    server.close();
  }
  // Updates come from this server from the next launch (updateSource.ts).
  pointUpdatesAtServer();
  teardown();
  void bootstrap().catch((e: Error) =>
    useUiStore.getState().pushError(errorCopy.title('connectionSetupFailed'), { detail: e }),
  );
}
