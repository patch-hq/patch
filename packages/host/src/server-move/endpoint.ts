// Where this host reaches its server (spec/11 § Moving the server). Normally
// the address it was installed with. When the server tells it to dial through its
// relay (`server.endpoint`), it starts a loopback bridge to that relay, keeps
// the bridge's address in `server-endpoint.json` and uses it from then on, also
// after a restart: the server may no longer be where the host's service unit
// says it is.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RelayConnection, type WebSocketCtor } from '@patch/relay';
import { startBridge, type Bridge } from '@patch/relay/bridge';
import { ServerEndpointRelay } from '@patch/wire';
import { writeDurably } from '@patch/wire/server-move-files';
import WebSocket from 'ws';
import { z } from 'zod';
import { freePort } from '../installer/join.js';

const FILE = 'server-endpoint.json';
const Saved = z.object({ relay: ServerEndpointRelay, port: z.number().int().positive() }).strict();

export interface EndpointOptions {
  patchHome: string;
  /** The address the host was installed with. */
  http: string;
  ws: string;
  /** The relay this host already reaches the server through, if it does. */
  relay: { channel: string } | null;
  /** Starts the loopback bridge; replaced in tests. */
  startBridge?: (relay: ServerEndpointRelay, port: number) => Promise<Bridge>;
}

function bridgeTo(relay: ServerEndpointRelay, port: number): Promise<Bridge> {
  const connection = RelayConnection.to(relay, {
    WebSocket: WebSocket as unknown as WebSocketCtor,
  });
  return startBridge({ connect: () => connection.session(), port });
}

export class ServerEndpoint {
  private httpUrl: string;
  private wsUrl: string;
  private channel: string | null;

  private constructor(private readonly o: EndpointOptions) {
    this.httpUrl = o.http;
    this.wsUrl = o.ws;
    this.channel = o.relay?.channel ?? null;
  }

  /** The endpoint this host starts with: the saved one if the server ever told it to move, else the installed one. */
  static async open(o: EndpointOptions): Promise<ServerEndpoint> {
    const endpoint = new ServerEndpoint(o);
    const path = join(o.patchHome, FILE);
    if (existsSync(path)) {
      const saved = Saved.parse(JSON.parse(readFileSync(path, 'utf8')));
      await endpoint.dial(saved.relay, saved.port);
    }
    return endpoint;
  }

  http(): string {
    return this.httpUrl;
  }

  ws(): string {
    return this.wsUrl;
  }

  private async dial(relay: ServerEndpointRelay, port: number): Promise<void> {
    await (this.o.startBridge ?? bridgeTo)(relay, port);
    this.httpUrl = `http://127.0.0.1:${port}`;
    this.wsUrl = `ws://127.0.0.1:${port}/ws`;
    this.channel = relay.channel;
  }

  /** The server says it is reached through `relay` from now on. A host already reaching it that way has nothing to do. */
  async repoint(relay: ServerEndpointRelay): Promise<void> {
    if (this.channel === relay.channel) return;
    const port = await freePort();
    await this.dial(relay, port);
    writeDurably(join(this.o.patchHome, FILE), `${JSON.stringify({ relay, port })}\n`);
  }
}
