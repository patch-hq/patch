// `patch-voice://pair?code=…`, the link the phone app hands to Patch Voice
// (src/lib/voiceLink.ts). Taking one asks first; on yes it pairs Patch Voice with
// the code it carries and lands it on Chats; a link that does not work says why.
// Pairing runs from the system-link hook (app/+native-intent.tsx), which has no
// screen to navigate, so the outcome is announced and the root layout acts on it.
//
// Anyone can put a link in front of a person, so a link never moves a paired
// phone to another server: that takes signing out first. What is shown is the
// parsed address, never the link's own text.

import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { OWNER_KEY } from '@patch/client';
import { addressOrigin, errorCopy, parsePairingUri, serverOrigin } from '@patch/wire';
import { getRoute, routeOf, type ServerRoute } from '../config';
import { isVoiceApp } from '../lib/appVariant';
import { loadCredential, store } from '../lib/credential';
import { confirmDestructive } from '../lib/dialogs';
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

function sameServer(a: ServerRoute | null, b: ServerRoute): boolean {
  if (a?.kind === 'direct' && b.kind === 'direct') return serverOrigin(a.url) === b.url;
  return (
    a?.kind === 'relay' &&
    b.kind === 'relay' &&
    a.relay.url === b.relay.url &&
    a.relay.channel === b.relay.channel &&
    a.relay.serverKey === b.relay.serverKey
  );
}

function sayRefused(e: Error): void {
  useUiStore.getState().pushError(errorCopy.title('pairingLinkRefused'), { detail: e.message });
}

/** Refuse, visibly, a link to another server than the one this phone is paired with. */
function refusedAsPaired(server: ServerRoute): boolean {
  if (loadCredential() === null || sameServer(getRoute(), server)) return false;
  sayRefused(
    new Error('This phone is already paired with another server. Sign out in Settings first.'),
  );
  return true;
}

function nameOf(server: ServerRoute): string {
  if (server.kind === 'direct') return server.url;
  const fingerprint = bytesToHex(sha256(server.relay.serverKey))
    .slice(0, 16)
    .replace(/.{4}(?=.)/g, '$& ');
  return `the server reached through ${addressOrigin(server.relay.url)} (key fingerprint ${fingerprint})`;
}

function askToPair(server: ServerRoute, code: string): void {
  if (refusedAsPaired(server)) return;
  // A signed-out phone still holds its account's unsent work (accountData.ts).
  const holdsAccount = loadCredential() !== null || store().getString(OWNER_KEY) !== undefined;
  confirmDestructive({
    title: 'Use this pairing link?',
    message:
      `A link wants to pair this phone with ${nameOf(server)}.` +
      (holdsAccount
        ? ' If that is a different account, everything of the current one on this phone is removed, including messages and recordings not sent yet.'
        : ''),
    action: 'Pair',
    onConfirm: () => {
      // Asked again on the tap: the phone may have been paired while the question was up.
      if (!refusedAsPaired(server))
        pairWithCode(code).then(() => paired.forEach((l) => l()), sayRefused);
    },
  });
}

/** Whether `url` is a pairing link and this is Patch Voice; when so, the user is asked about it. */
export function takeVoicePairLink(url: string): boolean {
  if (!isVoiceApp()) return false;
  const code = parseVoicePairLink(url);
  if (code === null) return false;
  try {
    askToPair(routeOf(parsePairingUri(code)), code);
  } catch (e) {
    sayRefused(e as Error);
  }
  return true;
}
