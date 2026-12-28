// The question asked before a link pairs this app: `patch://pair` in a test build
// (src/lib/openLink.ts) and `patch-voice://pair` on Patch Voice (src/voice/pairLink.ts).
// This is the seam for an enrolment confirmation screen: whatever replaces the
// dialog keeps the contract that only an explicit yes reaches `pair`.
//
// Anyone can put a link in front of a person, so a link never moves a paired
// phone to another server: that takes signing out first. What is shown is the
// parsed address, never the link's own text.

import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { OWNER_KEY } from '@patch/client';
import { addressOrigin, errorCopy, serverOrigin } from '@patch/wire';
import { getRoute, type ServerRoute } from '../config';
import { useUiStore } from '../stores/uiStore';
import { loadCredential, store } from './credential';
import { confirmDestructive } from './dialogs';

function sameServer(a: ServerRoute | null, b: ServerRoute): boolean {
  if (a?.kind === 'direct' && b.kind === 'direct') {
    const origin = serverOrigin(a.url);
    return origin !== null && origin === serverOrigin(b.url);
  }
  return (
    a?.kind === 'relay' &&
    b.kind === 'relay' &&
    a.relay.url === b.relay.url &&
    a.relay.channel === b.relay.channel &&
    a.relay.serverKey === b.relay.serverKey
  );
}

/** Refuse, visibly, a link to another server than the one this phone is paired with. */
function refusedAsPaired(server: ServerRoute | null): boolean {
  if (server === null || loadCredential() === null || sameServer(getRoute(), server)) return false;
  useUiStore.getState().pushError(errorCopy.title('pairingLinkRefused'), {
    detail: 'This phone is already paired with another server. Sign out in Settings first.',
  });
  return true;
}

function nameOf(server: ServerRoute | null): string {
  if (server === null) return 'the server it already uses';
  if (server.kind === 'direct') return String(serverOrigin(server.url));
  const fingerprint = bytesToHex(sha256(server.relay.serverKey))
    .slice(0, 16)
    .replace(/.{4}(?=.)/g, '$& ');
  return `the server reached through ${addressOrigin(server.relay.url)} (key fingerprint ${fingerprint})`;
}

/** Ask whether a link may pair this phone with `server` (null: the one it already uses). */
export function confirmPairing(server: ServerRoute | null, pair: () => void): void {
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
    // Asked again on the tap: the phone may have been paired while the question was up.
    onConfirm: () => {
      if (!refusedAsPaired(server)) pair();
    },
  });
}
