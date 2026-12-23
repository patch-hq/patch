// `patch-voice://pair?code=…`, the link the phone app hands to Patch Voice
// (src/lib/voiceLink.ts). Taking one asks first; on yes it pairs Patch Voice with
// the code it carries and lands it on Chats; a link that does not work says why.
// Pairing runs from the system-link hook (app/+native-intent.tsx), which has no
// screen to navigate, so the outcome is announced and the root layout acts on it.

import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { errorCopy, parsePairingUri } from '@patch/wire';
import { confirmPairing } from '../lib/pairConfirm';
import { pairWithCode } from '../lib/pairing';
import { parseVoicePairLink } from '../lib/voiceLink';
import { useUiStore } from '../stores/uiStore';

type Listener = () => void;
const paired = new Set<Listener>();

/** Run `listener` whenever a pairing link has paired this app. */
export function onVoicePaired(listener: Listener): () => void {
  paired.add(listener);
  return () => paired.delete(listener);
}

/** The server a pairing code names, as the question before pairing says it. Throws on a bad code. */
function serverNamed(code: string): string | null {
  const { server, relay } = parsePairingUri(code);
  if (relay === null) return server;
  const fingerprint = bytesToHex(sha256(relay.serverKey))
    .slice(0, 16)
    .replace(/.{4}(?=.)/g, '$& ');
  return `the server reached through ${relay.url} (key fingerprint ${fingerprint})`;
}

function sayRefused(e: Error): void {
  useUiStore.getState().pushError(errorCopy.title('pairingLinkRefused'), { detail: e.message });
}

/** Whether `url` is a Patch Voice pairing link; when it is, the user is asked about it. */
export function takeVoicePairLink(url: string): boolean {
  const code = parseVoicePairLink(url);
  if (code === null) return false;
  try {
    confirmPairing(serverNamed(code), () => {
      pairWithCode(code).then(() => paired.forEach((l) => l()), sayRefused);
    });
  } catch (e) {
    sayRefused(e as Error);
  }
  return true;
}
