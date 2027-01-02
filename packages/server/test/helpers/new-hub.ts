import { LiveChatState } from '../../src/live-chat-state.js';
import { SurfaceConnections } from '../../src/areas/connections.js';
import { DeviceNetworks } from '../../src/device-networks.js';
import { assembleWsHub, type WsPieces } from '../../src/ws/index.js';
import type { WsHub, WsHubDeps } from '../../src/ws-hub.js';

type Stored = 'chatState' | 'records' | 'roster' | 'permissions' | 'hostAsks';

/** What a hub under test is given in place of the stores it never reads: using one fails the test, loudly. */
const unused = (name: string) =>
  new Proxy(
    {},
    {
      get: (_target, key) => {
        throw new Error(`the hub under test used ${name}.${String(key)}`);
      },
    },
  ) as never;

/** A hub with its own connection set, and the pieces behind it, for tests that drive one directly. */
export function newPieces(
  given: Omit<WsHubDeps, Stored> & Partial<Pick<WsHubDeps, Stored>>,
): WsPieces & { connections: SurfaceConnections; networks: DeviceNetworks } {
  const deps: WsHubDeps = {
    chatState: new LiveChatState({ roster: unused('roster'), logger: given.logger }),
    records: unused('records'),
    roster: unused('roster'),
    hostAsks: unused('hostAsks'),
    permissions: {
      permissions: unused('permissions'),
      answers: () => 'pass',
      voiceAnswers: () => null,
    },
    ...given,
  };
  const connections = new SurfaceConnections({ logger: deps.logger, presence: deps.presence });
  const networks = new DeviceNetworks(async () => ({ country: null, note: 'not looked up' }));
  return { ...assembleWsHub(deps, { connections, networks }), connections, networks };
}

export function newHub(deps: Parameters<typeof newPieces>[0]): WsHub {
  return newPieces(deps).hub;
}

/** Hand a socket to the hub the way Fastify does on an upgrade to /ws. */
/** `address` is the public address the proxy reports for the client. */
export function connectSocket(hub: WsHub, socket: unknown, reqId: string, address?: string): void {
  hub.register({
    get: (_path: string, _opts: unknown, handler: (s: unknown, req: unknown) => void) =>
      handler(socket, {
        id: reqId,
        peer:
          address === undefined
            ? { address: '127.0.0.1', kind: 'direct' }
            : { address, kind: 'proxy' },
      }),
  } as never);
}
