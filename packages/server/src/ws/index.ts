import type { SurfaceConnections } from '../areas/connections.js';
import { WsHub, type WsHubDeps } from '../ws-hub.js';

/** What the hub is handed from the other areas rather than building itself. */
export interface WsHubPorts {
  connections: SurfaceConnections;
}

export function createWsHub(deps: WsHubDeps, ports: WsHubPorts): WsHub {
  return new WsHub(deps, ports.connections);
}
