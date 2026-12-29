// The only way for the server to ask a host something and wait for its answer: a route calls `ask`, then
// `unwrap` for the refusal to send, and keeps no map, timer or listener of its own. A new question needs its
// pair in `ANSWER_TO` (@patch/wire). `HostLink.attach` announces a host offline before it takes a new socket,
// so asks sent on the old one settle as offline rather than timing out.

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
    onFrame: (handler) =>
      void link.onEvent((frame, from) => {
        handler(frame, from);
      }),
    onGone: (handler) => {
      link.onHostStatus((hostId, status) => status === 'offline' && handler(hostId));
      link.onHostForgotten(handler);
    },
  };
}

type Asks = ReturnType<typeof createAsks<Frame & { requestId?: string }, typeof ANSWER_TO>>;

export function createHostAsks(deps: {
  hostLink: Link;
  idGenerator: () => string;
  logger: Pick<Logger, 'warn'>;
  refuseAway: RefuseAway;
}): Asks {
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

export type HostAsks = Asks;
