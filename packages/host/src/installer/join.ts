// Joining a machine to an account with one command (spec/10 § Host
// registration, spec/11 § Host installation): `PATCH_JOIN_CODE=<code> ./install`.
//
// The code is what a linked surface minted: either a bare single-use nonce (the
// server has a public address, which the bootstrap script already passed as
// `--server`) or a `patch-pair://` code naming a relay, for a server that is on
// a laptop and has no address of its own. In the relay case this machine
// registers through the relay and, once installed, keeps dialling through it
// (`../relayBridge.ts`).
//
// The installer reports where it has got to, so the surface that showed the
// command can show it too.

import { createServer } from 'node:net';
import { RelayClient, RelayConnection, type WebSocketCtor } from '@patch/relay';
import { parsePairingUri } from '@patch/wire';
import WebSocket from 'ws';

export interface JoinRelay {
  url: string;
  channel: string;
  serverKey: string;
}

export interface JoinCode {
  nonce: string;
  /** The server's address, when it is reached directly. */
  server?: string;
  relay?: JoinRelay;
}

export type JoinStage = 'connected' | 'download' | 'start' | 'done' | 'failed';

/** A bare nonce, or a `patch-pair://` code. A code that is neither is an error, not a guess. */
export function parseJoinCode(value: string): JoinCode {
  const v = value.trim();
  if (v.length === 0)
    throw new Error('PATCH_JOIN_CODE needs the code from the Add a computer or server command');
  if (!v.startsWith('patch-pair://')) return { nonce: v };
  const p = parsePairingUri(v);
  return {
    nonce: p.nonce,
    ...(p.server ? { server: p.server } : {}),
    ...(p.relay ? { relay: p.relay } : {}),
  };
}

/** A port nothing is listening on, for the loopback bridge this host will dial its server through. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

export interface RelayFetch {
  fetchImpl: typeof fetch;
  close(): void;
}

/**
 * A `fetch` that carries each request through the relay to the server and
 * ignores the origin it was given: the server has no address, only a channel.
 */
export async function relayFetch(
  relay: JoinRelay,
  connect: (relay: JoinRelay) => Promise<RelayClient> = (r) =>
    RelayClient.connect(r, { WebSocket: WebSocket as unknown as WebSocketCtor }),
): Promise<RelayFetch> {
  // An install outlasts a session the server or the network ends, so a request
  // after one has ended dials again. The first dial is made here, to say now
  // whether the server can be reached at all.
  const connection = new RelayConnection(() => connect(relay));
  await connection.session();
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const body = init?.body;
    const res = await connection.fetch(`${url.pathname}${url.search}`, {
      method: init?.method ?? 'GET',
      headers: Object.entries((init?.headers ?? {}) as Record<string, string>),
      ...(typeof body === 'string' ? { body } : {}),
    });
    const noBody = res.status === 204 || res.status === 304;
    return new Response(noBody ? null : res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  }) as typeof fetch;
  return { fetchImpl, close: () => connection.close() };
}

export interface Reporter {
  /** Say where this install has got to. Resolves false when the server does not know the code. */
  (stage: JoinStage, extra?: Record<string, unknown>): Promise<boolean>;
}

/**
 * Reports to the server. A refused code is the one answer that matters and is
 * returned; any other failure to report is said and the install goes on, since
 * the install itself does not depend on being watched.
 */
export function makeReporter(
  fetchImpl: typeof fetch,
  serverUrl: string,
  code: string,
  warn: (line: string) => void,
): Reporter {
  const base = serverUrl.replace(/\/+$/, '');
  return async (stage, extra = {}) => {
    try {
      const res = await fetchImpl(`${base}/api/auth/daemon/join/progress`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, stage, ...extra }),
      });
      if (res.status === 404) return false;
      if (!res.ok) warn(`patch install: could not report "${stage}" (HTTP ${res.status})`);
    } catch (err) {
      warn(`patch install: could not report "${stage}": ${(err as Error).message}`);
    }
    return true;
  };
}
