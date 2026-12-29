// Every link the system hands the app is decided by the link router
// (src/lib/linkRouter.ts) before a screen is chosen, and expo-router is only
// ever given a route the router produced. Anything else — a web
// page, a refusal — is carried out or shown, and the app stays where it is
// (or opens its start, when the link launched it).

import { routeLink } from '../src/lib/linkRouter';
import { carryOut } from '../src/lib/openLink';

export function redirectSystemPath({
  path,
  initial,
}: {
  path: string;
  initial: boolean;
}): string | null {
  const decision = routeLink(path);
  if (decision.kind === 'screen') return decision.route;
  carryOut(decision);
  return initial ? '/' : null;
}
