import { SurfaceConnections } from '../../src/areas/connections.js';
import { DeviceNetworks } from '../../src/device-networks.js';
import { assembleWsHub, type WsPieces } from '../../src/ws/index.js';
import type { WsHub, WsHubDeps } from '../../src/ws-hub.js';

/** A hub with its own connection set, and the pieces behind it, for tests that drive one directly. */
export function newPieces(
  deps: WsHubDeps,
): WsPieces & { connections: SurfaceConnections; networks: DeviceNetworks } {
  const connections = new SurfaceConnections({ logger: deps.logger, presence: deps.presence });
  const networks = new DeviceNetworks(async () => ({ country: null, note: 'not looked up' }));
  return { ...assembleWsHub(deps, { connections, networks }), connections, networks };
}

export function newHub(deps: WsHubDeps): WsHub {
  return newPieces(deps).hub;
}

/** Hand a socket to the hub the way Fastify does on an upgrade to /ws. */
/** `address` is the public address the proxy reports for the client. */
export function connectSocket(hub: WsHub, socket: unknown, reqId: string, address?: string): void {
  hub.register({
    get: (_path: string, _opts: unknown, handler: (s: unknown, req: unknown) => void) =>
      handler(socket, {
        id: reqId,
        headers: address === undefined ? {} : { 'cf-connecting-ip': address },
        socket: { remoteAddress: '127.0.0.1' },
      }),
  } as never);
}
