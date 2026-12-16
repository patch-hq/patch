import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import pino from 'pino';
import { installAccessLog } from '../src/accessLog.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

it('writes one access line per request and keeps request lines out of the main log', async () => {
  const d = mkdtempSync(join(tmpdir(), 'patch-acc-'));
  dirs.push(d);
  const main: string[] = [];
  const logger = pino({ level: 'info' }, { write: (s: string) => void main.push(s) });
  const app = Fastify({ loggerInstance: logger, disableRequestLogging: true });
  const path = join(d, 'logs', 'access.log');
  installAccessLog(app, path, logger);
  app.get('/ping', async () => ({ ok: true }));
  await app.inject('/ping');
  await app.close();
  const line = JSON.parse(readFileSync(path, 'utf8').trim());
  expect(line).toMatchObject({ method: 'GET', url: '/ping', status: 200 });
  expect(main.join('')).not.toMatch(/incoming request|request completed/);
});
