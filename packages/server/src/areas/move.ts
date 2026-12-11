import type { FastifyInstance } from 'fastify';
import type { BuildOptions } from '../app.js';
import { registerMoveRoutes } from '../server-move/routes.js';
import type { WsHub } from '../ws-hub.js';
import type { CoreArea } from './core.js';

const SERVER_SURFACE = '_server';

/** Moving this server to another machine (spec/11 § Moving the server): the routes, and the live parts the move reads. */
export function buildMoveArea(
  app: FastifyInstance,
  opts: BuildOptions,
  core: CoreArea,
  deps: { hub: WsHub },
): void {
  const { moves } = opts;
  if (!moves) return;
  const { hostLink } = core;
  moves.attach({
    roster: () => deps.hub.hosts(),
    sendToHost: (hostId, event) => hostLink.sendTo(hostId, SERVER_SURFACE, event),
    onlineHostIds: () => hostLink.onlineHostIds(),
    publish: (move) => deps.hub.sendToAll({ type: 'server.move.progress', move }),
  });
  hostLink.onHostStatus((hostId, status) => {
    if (status === 'online') moves.hostConnected(hostId);
  });
  registerMoveRoutes(app, { registry: core.registry, moves });
}
