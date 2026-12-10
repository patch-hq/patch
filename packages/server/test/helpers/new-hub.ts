import { SurfaceConnections } from '../../src/areas/connections.js';
import { assembleWsHub, type WsPieces } from '../../src/ws/index.js';
import type { WsHub, WsHubDeps } from '../../src/ws-hub.js';

/** A hub with its own connection set, and the pieces behind it, for tests that drive one directly. */
export function newPieces(deps: WsHubDeps): WsPieces & { connections: SurfaceConnections } {
  const connections = new SurfaceConnections({ logger: deps.logger, presence: deps.presence });
  return { ...assembleWsHub(deps, { connections }), connections };
}

export function newHub(deps: WsHubDeps): WsHub {
  return newPieces(deps).hub;
}

/** Hand a socket to the hub the way Fastify does on an upgrade to /ws. */
export function connectSocket(hub: WsHub, socket: unknown, reqId: string): void {
  hub.register({
    get: (_path: string, _opts: unknown, handler: (s: unknown, req: { id: string }) => void) =>
      handler(socket, { id: reqId }),
  } as never);
}
