import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { DURATION_BUCKETS, emptyBuckets, type TelemetryBatch } from '@patch/wire';
import { countedAddress } from '../src/address.js';
import { createCollector } from '../src/server.js';
import { TotalsStore } from '../src/store.js';
import { BATCHES_PER_ADDRESS_PER_MINUTE, MAX_KEYS_PER_DAY, OTHER_KEY } from '../src/limits.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const batch = (over: Partial<TelemetryBatch> = {}): TelemetryBatch => ({
  installId: '6f1c1f0e-0f3b-4f5e-9a55-0f5d3d3a1b11',
  day: '2026-12-16',
  appVersion: '0.3.6',
  platform: 'android',
  osMajor: 15,
  calls: {
    started: 2,
    completed: 1,
    failed: { connect: 0, microphone: 1, speech: 0, reply: 0, audio: 0 },
    timeToFirstReply: { ...emptyBuckets(), '1-2s': 1 },
    length: emptyBuckets(),
  },
  dictations: { started: 3, failed: 0 },
  updates: { applied: 1, failed: 0 },
  crashes: 0,
  engines: { 'groq whisper': 2 },
  ...over,
});

function setup(today = '2026-12-16') {
  const dir = mkdtempSync(join(tmpdir(), 'collector-'));
  dirs.push(dir);
  const store = new TotalsStore(dir, () => today);
  return { dir, store };
}

async function post(store: TotalsStore, body: unknown): Promise<number> {
  const server = createCollector(store);
  await new Promise<void>((r) => server.listen(0, r));
  const { port } = server.address() as AddressInfo;
  const res = await fetch(`http://127.0.0.1:${port}/v1/batch`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  server.close();
  return res.status;
}

describe('collector', () => {
  it('adds batches into the day and counts each install once', () => {
    const { store } = setup();
    store.record(batch());
    store.record(batch());
    store.record(batch({ installId: '7a2d2a1f-1a4c-4a6f-8b66-1a6e4e4b2c22', appVersion: '0.3.5' }));
    const [day] = store.days();
    expect(day).toMatchObject({ day: '2026-12-16', batches: 3, installs: 2 });
    expect(day!.counts['calls.started']).toBe(6);
    expect(day!.counts['calls.failed.microphone']).toBe(3);
    expect(day!.counts['timeToFirstReply.1-2s']).toBe(3);
    expect(day!.byVersion).toEqual({ '0.3.6': 2, '0.3.5': 1 });
    expect(day!.engines['groq whisper']).toBe(6);
  });

  it('keeps nothing that identifies an install once the day is over', () => {
    const { dir, store } = setup();
    store.record(batch());
    expect(readFileSync(join(dir, '2026-12-16.json'), 'utf8')).not.toContain('6f1c1f0e');
    const later = new TotalsStore(dir, () => '2026-12-17');
    later.prune();
    expect(readdirSync(dir)).toEqual(['2026-12-16.json']);
  });

  it('drops totals older than 90 days', () => {
    const { dir, store } = setup('2026-12-16');
    store.record(batch({ day: '2026-09-01' }));
    store.record(batch({ day: '2026-12-16' }));
    expect(readdirSync(dir).filter((f) => f.endsWith('.json'))).toEqual(['2026-12-16.json']);
  });

  it('accepts a documented batch and refuses one with an extra field', async () => {
    const { store } = setup();
    expect(await post(store, batch())).toBe(204);
    expect(await post(store, { ...batch(), deviceName: 'Pixel' })).toBe(422);
    expect(store.days()[0]!.batches).toBe(1);
  });

  it('says so when its own totals are unreadable', () => {
    const { dir, store } = setup();
    writeFileSync(join(dir, '2026-12-16.json'), '{broken');
    expect(() => store.record(batch())).toThrow(/unreadable/);
  });

  it('bounds what a caller can make it store', async () => {
    const { dir, store } = setup();
    expect(await post(store, batch({ day: '2031-01-01' }))).toBe(422);
    expect(await post(store, batch({ crashes: 1e308 }))).toBe(422);
    expect(readdirSync(dir)).toEqual([]);
    for (let i = 0; i < MAX_KEYS_PER_DAY + 5; i++) store.record(batch({ appVersion: `v${i}` }));
    const [day] = store.days();
    expect(Object.keys(day!.byVersion)).toHaveLength(MAX_KEYS_PER_DAY + 1);
    expect(day!.byVersion[OTHER_KEY]).toBe(5);
  });

  it('counts an IPv6 /64 as one caller', () => {
    expect(countedAddress('2001:db8:1:2::1')).toBe(
      countedAddress('2001:0db8:1:2:ffff:ffff:ffff:9'),
    );
    expect(countedAddress('2001:db8:1:3::1')).not.toBe(countedAddress('2001:db8:1:2::1'));
    expect(countedAddress('::ffff:203.0.113.9')).toBe('203.0.113.9');
  });

  it('refuses one address past its batches for the minute, and takes it again after', async () => {
    const { store } = setup();
    let time = 0;
    const server = createCollector(store, { now: () => time });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const send = async (): Promise<number> =>
      (
        await fetch(`http://127.0.0.1:${port}/v1/batch`, {
          method: 'POST',
          body: JSON.stringify(batch()),
        })
      ).status;
    for (let i = 0; i < BATCHES_PER_ADDRESS_PER_MINUTE; i++) expect(await send()).toBe(204);
    expect(await send()).toBe(429);
    time += 60_000;
    expect(await send()).toBe(204);
    server.closeAllConnections();
    server.close();
  });

  it('has a bucket for every duration the client can report', () => {
    expect(Object.keys(emptyBuckets())).toEqual([...DURATION_BUCKETS]);
  });
});
