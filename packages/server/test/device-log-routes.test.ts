// POST /api/devices/log-pull and /log-upload (spec/21 § Developer logging): a
// named device is asked for its log and answers over its own credential.

import { afterEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { registerCallerAuthority } from '../src/caller/authority.js';
import { Registry } from '../src/registry.js';
import { PresenceTracker } from '../src/presence.js';
import { registerDeviceLogRoutes } from '../src/device-log-routes.js';

const ACCOUNT = generateUserKeypair(() => new Uint8Array(32).fill(9));

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

async function setup(opts: { developerLogging: boolean; phoneOpen?: boolean; answerMs?: number }) {
  const registry = Registry.load(mkdtempSync(join(tmpdir(), 'patch-devlog-')));
  const { accountId } = registry.bootstrapAccount({ keypair: ACCOUNT });
  registry.upsertSurface({ surfaceId: 'cli', surfaceKind: 'terminal', label: 'cli', issuedAt: 1 });
  registry.upsertSurface({
    surfaceId: 'phone',
    surfaceKind: 'mobile',
    label: 'Pixel',
    issuedAt: 1,
  });
  const token = (surfaceId: string, surfaceKind: 'terminal' | 'mobile', label: string) =>
    mintSurfaceCredential({ userPrivateKey: ACCOUNT.privateKey, surfaceId, surfaceKind, label });
  const cli = await token('cli', 'terminal', 'cli');
  const phone = await token('phone', 'mobile', 'Pixel');
  const presence = new PresenceTracker();
  presence.online(accountId, 'phone', 'mobile', 1000);
  const sent: WireEvent[] = [];
  const goneHandlers: Array<(surfaceId: string) => void> = [];
  const app = Fastify();
  registerCallerAuthority(app, registry);
  registerDeviceLogRoutes(app, {
    logger: pino({ level: 'silent' }),
    registry,
    presence,
    connections: {
      sendToSurface: (_id: string, event: WireEvent) => {
        if (opts.phoneOpen === false) return false;
        sent.push(event);
        return true;
      },
      onSurfaceGone: (h: (surfaceId: string) => void) => (goneHandlers.push(h), () => undefined),
    } as never,
    settings: { current: () => ({ developerLogging: opts.developerLogging }) as never },
    idGenerator: () => 'req1',
    answerMs: opts.answerMs ?? 5000,
  });
  closers.push(() => app.close());
  const post = (url: string, bearer: string, payload: unknown) =>
    app.inject({
      method: 'POST',
      url,
      headers: { authorization: `Bearer ${bearer}` },
      payload: payload as never,
    });
  const gone = (surfaceId: string): void => goneHandlers.forEach((h) => h(surfaceId));
  return { sent, post, cli, phone, gone };
}

describe('device log pull', () => {
  it('is refused while developer logging is off', async () => {
    const t = await setup({ developerLogging: false });
    const r = await t.post('/api/devices/log-pull', t.cli, { device: 'Pixel', sinceMs: 0 });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe('developer_logging_off');
    expect(t.sent).toEqual([]);
  });

  it('asks the named device and returns what it uploads', async () => {
    const t = await setup({ developerLogging: true });
    const pull = t.post('/api/devices/log-pull', t.cli, { device: 'pixel', sinceMs: 42 });
    await waitFor(() => t.sent.length === 1);
    expect(t.sent[0]).toEqual({ type: 'device.log_request', requestId: 'req1', sinceMs: 42 });
    const up = await t.post('/api/devices/log-upload/req1', t.phone, { content: '{"t":1}\n' });
    expect(up.statusCode).toBe(200);
    const r = await pull;
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ device: 'Pixel', content: '{"t":1}\n' });
  });

  it('reports a device that says it could not', async () => {
    const t = await setup({ developerLogging: true });
    const pull = t.post('/api/devices/log-pull', t.cli, { device: 'Pixel', sinceMs: 0 });
    await waitFor(() => t.sent.length === 1);
    await t.post('/api/devices/log-upload/req1', t.phone, { error: 'disk full' });
    const r = await pull;
    expect(r.statusCode).toBe(502);
    expect(r.json().message).toContain('disk full');
  });

  it('times out on a silent device and says so', async () => {
    const t = await setup({ developerLogging: true, answerMs: 50 });
    const r = await t.post('/api/devices/log-pull', t.cli, { device: 'Pixel', sinceMs: 0 });
    expect(r.statusCode).toBe(504);
    expect(r.json().error).toBe('device_timeout');
  });

  it('ends at once, not at the timeout, when the device closes its connection', async () => {
    const t = await setup({ developerLogging: true, answerMs: 60_000 });
    const pull = t.post('/api/devices/log-pull', t.cli, { device: 'Pixel', sinceMs: 0 });
    await waitFor(() => t.sent.length === 1);
    t.gone('other-surface');
    t.gone('phone');
    const r = await pull;
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe('device_offline');
  });

  it('404s an unknown device and refuses an upload from another surface', async () => {
    const t = await setup({ developerLogging: true });
    expect(
      (await t.post('/api/devices/log-pull', t.cli, { device: 'Nokia', sinceMs: 0 })).statusCode,
    ).toBe(404);
    const pull = t.post('/api/devices/log-pull', t.cli, { device: 'Pixel', sinceMs: 0 });
    await waitFor(() => t.sent.length === 1);
    expect((await t.post('/api/devices/log-upload/req1', t.cli, { content: 'x' })).statusCode).toBe(
      404,
    );
    await t.post('/api/devices/log-upload/req1', t.phone, { content: 'ok' });
    await pull;
  });

  it('409s a device with no open connection', async () => {
    const t = await setup({ developerLogging: true, phoneOpen: false });
    const r = await t.post('/api/devices/log-pull', t.cli, { device: 'Pixel', sinceMs: 0 });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe('device_offline');
  });
});

async function waitFor(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  if (!cond()) throw new Error('condition not reached');
}
