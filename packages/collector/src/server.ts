import { createServer, type IncomingMessage, type Server } from 'node:http';
import { isIP } from 'node:net';
import { TelemetryBatch } from '@patch/wire';
import { countedAddress } from './address.js';
import {
  BATCHES_PER_ADDRESS_PER_MINUTE,
  BATCHES_PER_MINUTE,
  HEADERS_DEADLINE_MS,
  MAX_BODY_BYTES,
  MAX_CONNECTIONS,
  REQUEST_DEADLINE_MS,
} from './limits.js';
import type { TotalsStore } from './store.js';

/** The one forwarding header a proxy on this machine is believed on (`COLLECTOR_TRUSTED_PROXY`). */
export const TRUSTED_PROXIES = ['x-forwarded-for', 'cf-connecting-ip'] as const;
export type TrustedProxy = (typeof TRUSTED_PROXIES)[number];

export interface CollectorOptions {
  trustedProxy?: TrustedProxy;
  /** Clock, for tests. */
  now?: () => number;
}

/** Who is asking: the socket's address, or what a proxy on this machine says in the trusted header. */
function addressOf(req: IncomingMessage, trusted: TrustedProxy | undefined): string {
  const remote = req.socket.remoteAddress ?? '';
  const here = remote === '::1' || /^(::ffff:)?127\./.test(remote);
  if (!here || trusted === undefined) return remote;
  const raw = req.headers[trusted];
  const last = (Array.isArray(raw) ? raw.join(',') : (raw ?? '')).split(',').pop()?.trim();
  return last && isIP(last) !== 0 ? last : remote;
}

/** One minute's batches, by address (an IPv6 /64 is one). It holds no more addresses than batches it takes. */
function batchLimit(now: () => number): (address: string) => boolean {
  let windowStart = now();
  let total = 0;
  const byAddress = new Map<string, number>();
  return (address) => {
    if (now() - windowStart >= 60_000) {
      windowStart = now();
      total = 0;
      byAddress.clear();
    }
    const mine = byAddress.get(address) ?? 0;
    if (mine >= BATCHES_PER_ADDRESS_PER_MINUTE || total >= BATCHES_PER_MINUTE) return false;
    byAddress.set(address, mine + 1);
    total += 1;
    return true;
  };
}

/** `POST /v1/batch` takes one documented batch and answers 204; anything else is refused. Nothing about the sender is kept. */
export function createCollector(store: TotalsStore, opts: CollectorOptions = {}): Server {
  const take = batchLimit(opts.now ?? Date.now);
  const timeouts = {
    headersTimeout: HEADERS_DEADLINE_MS,
    requestTimeout: REQUEST_DEADLINE_MS,
    connectionsCheckingInterval: 1_000,
  };
  const server = createServer(timeouts, (req, res) => {
    if (req.method === 'GET' && req.url === '/healthz') {
      res.writeHead(200).end('ok');
      return;
    }
    if (req.method !== 'POST' || req.url !== '/v1/batch') {
      res.writeHead(404).end();
      return;
    }
    if (!take(countedAddress(addressOf(req, opts.trustedProxy)))) {
      res.writeHead(429, { connection: 'close' }).end('too many batches: try again in a minute');
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        res.writeHead(413).end();
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (res.writableEnded) return;
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        res.writeHead(400).end('not json');
        return;
      }
      const parsed = TelemetryBatch.safeParse(body);
      if (!parsed.success) {
        res
          .writeHead(422, { 'content-type': 'application/json' })
          .end(JSON.stringify({ issues: parsed.error.issues }));
        return;
      }
      const refused = store.refusal(parsed.data);
      if (refused !== null) {
        res.writeHead(422).end(refused);
        return;
      }
      let stored: boolean;
      try {
        stored = store.record(parsed.data);
      } catch (err) {
        process.stderr.write(`collector: could not record a batch: ${(err as Error).message}\n`);
        res.writeHead(500).end();
        return;
      }
      if (!stored) {
        process.stderr.write('collector: the day is full of installs; refused a new one\n');
        res.writeHead(503).end('too many installs today');
        return;
      }
      res.writeHead(204).end();
    });
  });
  server.maxConnections = MAX_CONNECTIONS;
  return server;
}
