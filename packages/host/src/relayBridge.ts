// A host whose server it can only reach through a relay (spec/10 § Relay,
// spec/02 § Installation). The server is on a laptop with no public address, so
// the host dials a loopback listener on its own machine instead; every request
// and WebSocket that listener receives is carried through the end-to-end
// encrypted session to the server and made again there. The host's own code
// still just dials `PATCH_SERVER_URL`, which the installer pointed at the
// listener.

import { RelayConnection, type WebSocketCtor } from '@patch/relay';
import type { Bridge } from '@patch/relay/bridge';
import WebSocket from 'ws';
import { patchHomeFrom } from './config.js';
import { startKeyedBridge } from './keyedBridge.js';
import { vetServerAddress } from './serverAddress.js';

export interface RelayBridgeEnv {
  url: string;
  channel: string;
  serverKey: string;
  port: number;
}

/**
 * The relay this host reaches its server through, from its service environment.
 * Absent when the host dials its server directly. A half-set environment is an
 * error: guessing the rest would send the host to the wrong place silently.
 */
export function relayBridgeEnv(env: NodeJS.ProcessEnv): RelayBridgeEnv | null {
  const url = env['PATCH_RELAY_URL'];
  const channel = env['PATCH_RELAY_CHANNEL'];
  const serverKey = env['PATCH_RELAY_SERVER_KEY'];
  const port = env['PATCH_RELAY_BRIDGE_PORT'];
  if (!url && !channel && !serverKey && !port) return null;
  if (!url || !channel || !serverKey || !port) {
    throw new Error(
      'the relay is half configured: PATCH_RELAY_URL, PATCH_RELAY_CHANNEL, PATCH_RELAY_SERVER_KEY and PATCH_RELAY_BRIDGE_PORT go together',
    );
  }
  const n = Number(port);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error(`PATCH_RELAY_BRIDGE_PORT is not a port: ${port}`);
  }
  return { url: vetServerAddress(url, env), channel, serverKey, port: n };
}

/** Start the loopback bridge when the environment names a relay; the listener to dial, else null. */
export async function startRelayBridgeFromEnv(env: NodeJS.ProcessEnv): Promise<Bridge | null> {
  const cfg = relayBridgeEnv(env);
  if (cfg === null) return null;
  const connection = RelayConnection.to(
    { url: cfg.url, channel: cfg.channel, serverKey: cfg.serverKey },
    { WebSocket: WebSocket as unknown as WebSocketCtor },
  );
  return startKeyedBridge({
    patchHome: patchHomeFrom(env),
    port: cfg.port,
    connect: () => connection.session(),
  });
}
