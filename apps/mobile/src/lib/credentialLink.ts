// The credential link: `patch://pair?credential=<credential>&server=<origin>`.
// It pairs this phone with a credential minted elsewhere (`mint-surface-jwt`),
// for test rigs and the emulator smoke; people pair by scanning a
// `patch-pair://` code (app/pair.tsx). No server address is built into the app,
// so a link that is to yield a usable phone names the server too.
//
// Older links put anything, or nothing, where `pair` is (`patch://x?…`,
// `patch://?…`). The link is recognised by its `credential` parameter alone, so
// those still pair.

import * as Linking from 'expo-linking';
import { setRoute } from '../config';
import { saveCredential } from './credential';
import { pointUpdatesAtServer } from './updateSource';

/** Pair with the credential `url` carries. False when it carries none. */
export function acceptCredentialLink(url: string): boolean {
  const params = Linking.parse(url).queryParams ?? {};
  const credential = params['credential'];
  if (typeof credential !== 'string' || credential.length === 0) return false;
  saveCredential(credential);
  const server = params['server'];
  if (typeof server === 'string' && server.length > 0) setRoute({ kind: 'direct', url: server });
  pointUpdatesAtServer();
  return true;
}
