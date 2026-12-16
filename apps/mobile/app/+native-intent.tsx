// Every link the system hands the app passes through here before a screen is
// chosen. A credential link is checked with its server first
// (src/lib/credentialLink.ts): the app stays where it is — on the pairing it
// already had, or at pairing if it had none — and starts on the new credential
// only once the server has taken it (the pairing screen moves on to Chats when
// the phone connects). A refused link says so and changes
// nothing. A call or voice-note link is an action, not a screen: the root
// layout acts on it, and the app stays where it is (or opens its start, when
// the link launched it). A `patch-voice://pair` link is Patch Voice's: it pairs with
// the code it carries (src/voice/pairLink.ts). Any other link goes on as it came.

import { errorCopy } from '@patch/wire';
import { openCredentialLink, parseCredentialLink } from '../src/lib/credentialLink';
import { bootstrap, teardown } from '../src/lib/bootstrap';
import { resolveDeepLink } from '../src/lib/deepLink';
import { takeVoicePairLink } from '../src/voice/pairLink';
import { useUiStore } from '../src/stores/uiStore';

/** Start the app again on the credential a link just paired it with. */
function startOnNewPairing(): void {
  teardown();
  void bootstrap().catch((e: Error) =>
    useUiStore.getState().pushError(errorCopy.title('connectionSetupFailed'), { detail: e }),
  );
}

export function redirectSystemPath({
  path,
  initial,
}: {
  path: string;
  initial: boolean;
}): string | null {
  // Patch Voice's own link, from the phone app's Set up on this phone: pair, and the layout lands on Chats.
  if (takeVoicePairLink(path)) return initial ? '/' : null;
  const action = resolveDeepLink(path)?.kind;
  if (action === 'call' || action === 'voice-note') return initial ? '/' : null;
  if (!parseCredentialLink(path)) return path;
  void openCredentialLink(path, startOnNewPairing);
  return initial ? '/' : null;
}
