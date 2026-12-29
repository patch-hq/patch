// The untrusted webhook ingress rate limiter (spec/10-auth.md: webhook callers
// are untrusted; rate-limit them). Each address has its own bucket per source
// IP, so one noisy sender cannot 429 another, and a refused hit writes nothing
// under the data dir (an address id such as `todoist` is well known).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { INGRESS_RATE_LIMIT_MAX } from '../src/jobs/ingress-rate-limit.js';

describe('webhook ingress rate limiting', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-ingress-rl-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function setup() {
    const registry = Registry.load(dir);
    const link = new InProcessHostLink();
    const built = await buildAll({ logger: false, registry, hostLink: link });
    return { built, link };
  }

  function makeJob(built: Awaited<ReturnType<typeof setup>>['built'], name: string) {
    return built.jobs.create({
      name,
      // `filter: 'false'` — every accepted hit is logged then filter-rejected,
      // so the audit line count is exercised without dispatching anything.
      filter: 'false',
      trigger: { type: 'webhook', check: { type: 'none' } },
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'go' },
    });
  }

  const addressOf = (job: { trigger: unknown }): string =>
    (job.trigger as { address: string }).address;
  const hit = (built: Awaited<ReturnType<typeof setup>>['built'], id: string) =>
    built.app.inject({
      method: 'POST',
      url: `/api/webhooks/${id}`,
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });

  it('an address refuses more than the limit with 429, not the 500 safety net', async () => {
    const { built } = await setup();
    try {
      const address = addressOf(makeJob(built, 'rl-limited'));
      const over = 5;
      const codes: number[] = [];
      for (let i = 0; i < INGRESS_RATE_LIMIT_MAX + over; i++) {
        codes.push((await hit(built, address)).statusCode);
      }
      expect(codes.filter((c) => c === 200)).toHaveLength(INGRESS_RATE_LIMIT_MAX);
      // @fastify/rate-limit throws whatever errorResponseBuilder returns, so it
      // must carry a statusCode.
      expect(codes.filter((c) => c === 429)).toHaveLength(over);
    } finally {
      await built.app.close();
    }
  });

  it('each address gets its OWN bucket — one noisy sender cannot silence another', async () => {
    const { built } = await setup();
    try {
      const noisy = addressOf(makeJob(built, 'rl-noisy'));
      const quiet = addressOf(makeJob(built, 'rl-quiet'));
      for (let i = 0; i < INGRESS_RATE_LIMIT_MAX; i++) await hit(built, noisy);
      expect((await hit(built, noisy)).statusCode).toBe(429);
      expect((await hit(built, quiet)).statusCode).toBe(200);
    } finally {
      await built.app.close();
    }
  });

  it('the addresses of one IPv6 network share a bucket, so taking a new one buys nothing', async () => {
    const { built } = await setup();
    try {
      const url = `/api/webhooks/${addressOf(makeJob(built, 'rl-v6'))}`;
      const from = async (remoteAddress: string) =>
        (await built.app.inject({ method: 'POST', url, remoteAddress, payload: {} })).statusCode;
      for (let i = 1; i <= INGRESS_RATE_LIMIT_MAX; i++) {
        await from(`2001:db8:0:1::${i.toString(16)}`);
      }
      expect(await from('2001:db8:0:1:ffff::1')).toBe(429);
      expect(await from('2001:db8:0:2::1')).toBe(200);
    } finally {
      await built.app.close();
    }
  });

  it('a 429 for an UNKNOWN address mints no file in the data dir', async () => {
    const { built } = await setup();
    try {
      const unknown = 'a_01ARZ3NDEKTSV4RRFFQ69G5FAV';
      for (let i = 0; i < INGRESS_RATE_LIMIT_MAX + 3; i++) await hit(built, unknown);
      expect(existsSync(join(dir, 'webhooks', `${unknown}.received.json`))).toBe(false);
      expect(existsSync(join(dir, 'webhooks', `${unknown}.jsonl`))).toBe(false);
    } finally {
      await built.app.close();
    }
  });

  it('made-up address ids share one bucket, so naming a new one buys nothing', async () => {
    const { built } = await setup();
    try {
      const codes: number[] = [];
      for (let i = 0; i < INGRESS_RATE_LIMIT_MAX + 3; i++) {
        codes.push(
          (await hit(built, `a_01ARZ3NDEKTSV4RRFFQ69G${String(i).padStart(4, '0')}`)).statusCode,
        );
      }
      expect(codes.filter((c) => c === 404)).toHaveLength(INGRESS_RATE_LIMIT_MAX);
      expect(codes.filter((c) => c === 429)).toHaveLength(3);
    } finally {
      await built.app.close();
    }
  });

  it('refuses an unknown address without reading its body', async () => {
    const { built } = await setup();
    try {
      // A body that would fail to parse: a 404 rather than a 400 says it was never read.
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/webhooks/a_01ARZ3NDEKTSV4RRFFQ69G5FAV',
        headers: { 'content-type': 'application/json' },
        payload: '{not json',
      });
      expect(res.statusCode).toBe(404);
    } finally {
      await built.app.close();
    }
  });

  it('refused hits on a checked address count against its bucket and write no log', async () => {
    const { built } = await setup();
    try {
      const job = built.jobs.create({
        name: 'rl-checked',
        trigger: {
          type: 'webhook',
          check: { type: 'token', from: { in: 'header', name: 'x-test' } },
          secret: 's3cret',
        },
        action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'go' },
      });
      const codes: number[] = [];
      for (let i = 0; i < INGRESS_RATE_LIMIT_MAX + 3; i++)
        codes.push((await hit(built, addressOf(job))).statusCode);
      expect(codes.filter((c) => c === 401)).toHaveLength(INGRESS_RATE_LIMIT_MAX);
      expect(codes.filter((c) => c === 429)).toHaveLength(3);
      expect(existsSync(join(dir, 'webhooks', `${job.id}.jsonl`))).toBe(false);
    } finally {
      await built.app.close();
    }
  });
});
