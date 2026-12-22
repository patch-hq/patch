// The question asked before a link pairs this app: `patch://pair` on the phone
// (src/lib/openLink.ts) and `patch-voice://pair` on Patch Voice (src/voice/pairLink.ts).
// This is the seam for an enrolment confirmation screen: whatever replaces the
// dialog keeps the contract that only an explicit yes reaches `pair`.

import { confirmDestructive } from './dialogs';

export function confirmPairing(server: string | null, pair: () => void): void {
  confirmDestructive({
    title: 'Use this pairing link?',
    message:
      server === null
        ? 'A link wants to pair this phone with the server it already uses.'
        : `A link wants to pair this phone with ${server}.`,
    action: 'Pair',
    onConfirm: pair,
  });
}
