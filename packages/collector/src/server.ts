import { createServer, type Server } from 'node:http';
import { TelemetryBatch } from '@patch/wire';
import type { TotalsStore } from './store.js';

const MAX_BODY_BYTES = 16 * 1024;

/** `POST /v1/batch` takes one documented batch and answers 204; anything else is refused. Nothing about the sender is kept. */
export function createCollector(store: TotalsStore): Server {
  return createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/healthz') {
      res.writeHead(200).end('ok');
      return;
    }
    if (req.method !== 'POST' || req.url !== '/v1/batch') {
      res.writeHead(404).end();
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
      try {
        store.record(parsed.data);
      } catch (err) {
        process.stderr.write(`collector: could not record a batch: ${(err as Error).message}\n`);
        res.writeHead(500).end();
        return;
      }
      res.writeHead(204).end();
    });
  });
}
