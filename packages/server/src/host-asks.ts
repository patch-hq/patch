// How the server asks a host something and waits for its answer. This is the only way to do it: a route calls
// `asks.ask` and `asks.refusal` (see `peer-asks.ts` for what an ask guarantees) and keeps no map, timer or
// listener of its own. A new question gets its pair in `@patch/wire` (`ANSWER_TO`).
//
// A host that re-attaches on a new socket is announced offline first (`HostLink.attach`), so what was asked
// of the old socket settles as `offline` here and is never left to time out.

import type { Logger } from 'pino';
import { ANSWER_TO } from '@patch/wire';
import type { RefuseAway } from './host-away-refusal.js';
import type { HostLink } from './host-link.js';
import { createAsks, type AskPeers } from './peer-asks.js';

type Link = Pick<
  HostLink,
  'sendTo' | 'sendRouted' | 'onEvent' | 'onHostStatus' | 'onHostForgotten'
>;

type Frame = Parameters<HostLink['send']>[1];

export function hostPeers(link: Link): AskPeers<Frame> {
  return {
    route: (surfaceId, frame, hostId) =>
      hostId === undefined
        ? link.sendRouted(surfaceId, frame)
        : link.sendTo(hostId, surfaceId, frame)
          ? hostId
          : null,
    onFrame: (handler) => void link.onEvent((frame, from) => handler(frame, from)),
    onGone: (handler) => {
      link.onHostStatus((hostId, status) => status === 'offline' && handler(hostId));
      link.onHostForgotten(handler);
    },
  };
}

export function createHostAsks(deps: {
  hostLink: Link;
  idGenerator: () => string;
  logger: Pick<Logger, 'warn'>;
  refuseAway: RefuseAway;
}) {
  return createAsks<Frame & { requestId?: string }, typeof ANSWER_TO>(
    hostPeers(deps.hostLink),
    ANSWER_TO,
    {
      ...deps,
      away: (hostId) =>
        hostId === null
          ? { error: 'host_offline', message: 'The host is offline' }
          : deps.refuseAway(hostId),
    },
  );
}

export type HostAsks = ReturnType<typeof createHostAsks>;
