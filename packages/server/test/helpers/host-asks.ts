// The asking core of a server with no host attached: the real one over a link nothing is linked to, so
// every ask ends offline at once, as it does for a server with no host.

import { makeRefuseAway } from '../../src/host-away-refusal.js';
import { createHostAsks, type HostAsks } from '../../src/host-asks.js';
import { InProcessHostLink } from './in-process-host-link.js';

export function hostAsksWithNoHost(): HostAsks {
  const hostLink = new InProcessHostLink();
  hostLink.setHostId(null);
  hostLink.reachable = false;
  let n = 0;
  return createHostAsks({
    hostLink,
    idGenerator: () => `ask-${++n}`,
    logger: { warn: () => undefined },
    refuseAway: makeRefuseAway({ hostLabel: (id) => id }, { hostAwayKind: () => 'offline' }),
  });
}
