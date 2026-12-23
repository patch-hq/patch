// Where this host reaches its server (spec/11 § Moving the server). Normally
// the address it was installed with. When the server tells it to dial through its
// relay (`server.endpoint`), it starts a loopback bridge to that relay, keeps
// the bridge's address in `server-endpoint.json` and uses it from then on, also
// after a restart: the server may no longer be where the host's service unit
// says it is.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RelayConnection, type WebSocketCtor } from '@patch/relay';
import type { Bridge } from '@patch/relay/bridge';
import { ServerEndpointRelay } from '@patch/wire';
import { writeDurably } from '@patch/wire/server-move-files';
import WebSocket from 'ws';
import { z } from 'zod';
import { freePort } from '../installer/join.js';
import { startKeyedBridge } from '../keyedBridge.js';
import { ServerAddressRefused, vetServerAddress, type ServerAddress } from '../serverAddress.js';

const FILE = 'server-endpoint.json';
const Saved = z.object({ relay: ServerEndpointRelay, port: z.number().int().positive() }).strict();

export interface EndpointOptions {
  patchHome: string;
  /** The address the host was installed with, as configured. */
  http: string;
  ws: string;
  /** This host's own environment, which alone can allow a plain-http server (serverAddress.ts). */
  env: NodeJS.ProcessEnv;
  /** The relay this host already reaches the server through, if it does. */
  relay: { channel: string } | null;
  /** Starts the loopback bridge; replaced in tests. */
  startBridge?: (relay: ServerEndpointRelay, port: number) => Promise<Bridge>;
}

function bridgeTo(patchHome: string, relay: ServerEndpointRelay, port: number): Promise<Bridge> {
  const connection = RelayConnection.to(relay, {
    WebSocket: WebSocket as unknown as WebSocketCtor,
  });
  return startKeyedBridge({ patchHome, port, connect: () => connection.session() });
}

export class ServerEndpoint {
  /** Where the server is, or why this host will not dial the address it has. */
  private address: { http: ServerAddress; ws: ServerAddress } | ServerAddressRefused;
  private channel: string | null;

  private constructor(private readonly o: EndpointOptions) {
    try {
      this.address = { http: vetServerAddress(o.http, o.env), ws: vetServerAddress(o.ws, o.env) };
    } catch (err) {
      if (!(err instanceof ServerAddressRefused)) throw err;
      this.address = err;
    }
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

  /** Throws `ServerAddressRefused` when this host has no address it may dial. */
  http(): ServerAddress {
    if (this.address instanceof ServerAddressRefused) throw this.address;
    return this.address.http;
  }

  /** Throws `ServerAddressRefused` when this host has no address it may dial. */
  ws(): ServerAddress {
    if (this.address instanceof ServerAddressRefused) throw this.address;
    return this.address.ws;
  }

  /** Why this host is not dialling its server, when it is refusing to. */
  refusal(): string | undefined {
    return this.address instanceof ServerAddressRefused ? this.address.message : undefined;
  }

  private async dial(relay: ServerEndpointRelay, port: number): Promise<void> {
    vetServerAddress(relay.url, this.o.env);
    await (this.o.startBridge ?? ((r, p) => bridgeTo(this.o.patchHome, r, p)))(relay, port);
    this.address = {
      http: vetServerAddress(`http://127.0.0.1:${port}`, this.o.env),
      ws: vetServerAddress(`ws://127.0.0.1:${port}/ws`, this.o.env),
    };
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
