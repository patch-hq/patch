// Every link the system hands the app is decided by the link router
// (src/lib/linkRouter.ts) before a screen is chosen, and expo-router is only
// ever given a route the router produced. Anything else — a pairing request, a
// web page, a refusal — is carried out or shown, and the app stays where it is
// (or opens its start, when the link launched it). A `patch-voice://pair` link
// is Patch Voice's: it asks, then pairs with the code it carries (src/voice/pairLink.ts).

import { routeLink } from '../src/lib/linkRouter';
import { carryOut } from '../src/lib/openLink';
import { takeVoicePairLink } from '../src/voice/pairLink';

export function redirectSystemPath({
  path,
  initial,
}: {
  path: string;
  initial: boolean;
}): string | null {
  // Patch Voice's own link, from the phone app's Set up on this phone: ask, pair, and the layout lands on Chats.
  if (takeVoicePairLink(path)) return initial ? '/' : null;
  const decision = routeLink(path);
  if (decision.kind === 'screen') return decision.route;
  carryOut(decision);
  return initial ? '/' : null;
}
