import { SurfaceConnections } from '../../src/areas/connections.js';
import { createWsHub } from '../../src/ws/index.js';
import type { WsHub, WsHubDeps } from '../../src/ws-hub.js';

/** A hub with its own connection set, for tests that build one directly. */
export function newHub(deps: WsHubDeps): WsHub {
  const connections = new SurfaceConnections({ logger: deps.logger, presence: deps.presence });
  return createWsHub(deps, { connections });
}
