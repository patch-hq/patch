// `patch-voice://pair?code=…`, the link the phone app hands to Patch Voice
// (src/lib/voiceLink.ts). Taking one pairs Patch Voice with the code it carries
// and lands it on Chats; a link that does not work says why. Pairing runs from the
// system-link hook (app/+native-intent.tsx), which has no screen to navigate, so
// the outcome is announced and the root layout acts on it.

import { errorCopy } from '@patch/wire';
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

/** Whether `url` is a Patch Voice pairing link; when it is, pairing has begun. */
export function takeVoicePairLink(url: string): boolean {
  const code = parseVoicePairLink(url);
  if (code === null) return false;
  pairWithCode(code).then(
    () => paired.forEach((l) => l()),
    (e: Error) =>
      useUiStore.getState().pushError(errorCopy.title('pairingLinkRefused'), { detail: e.message }),
  );
  return true;
}
