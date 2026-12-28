// `patch-voice://pair?code=…`, the link the phone app hands to Patch Voice
// (src/lib/voiceLink.ts). Taking one asks first; on yes it pairs Patch Voice with
// the code it carries and lands it on Chats; a link that does not work says why.
// Pairing runs from the system-link hook (app/+native-intent.tsx), which has no
// screen to navigate, so the outcome is announced and the root layout acts on it.

import { errorCopy, parsePairingUri } from '@patch/wire';
import type { ServerRoute } from '../config';
import { isVoiceApp } from '../lib/appVariant';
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

/** The server a pairing code names. Throws on a bad code. */
function serverNamed(code: string): ServerRoute {
  const { server, relay } = parsePairingUri(code);
  return relay === null ? { kind: 'direct', url: server as string } : { kind: 'relay', relay };
}

function sayRefused(e: Error): void {
  useUiStore.getState().pushError(errorCopy.title('pairingLinkRefused'), { detail: e.message });
}

/** Whether `url` is a pairing link and this is Patch Voice; when so, the user is asked about it. */
export function takeVoicePairLink(url: string): boolean {
  if (!isVoiceApp()) return false;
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
