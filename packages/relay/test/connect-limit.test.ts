// The limits on what one address may ask of a relay, driven until it refuses.
// Against an external relay this file runs last: it uses the address's minute up.

import { afterEach, beforeEach, expect, it } from 'vitest';
import { networkInterfaces } from 'node:os';
import WebSocket from 'ws';
import { channelFor, generateServerIdentity } from '../src/crypto.js';
import { createRelayServer } from '../src/server.js';
import { external, startRelay, type TestRelay } from './target.js';

let relay: TestRelay;
const held: WebSocket[] = [];
beforeEach(async () => {
  relay = await startRelay({ trustedProxy: 'x-forwarded-for' });
});
afterEach(async () => {
  for (const ws of held.splice(0)) ws.on('error', () => undefined).terminate();
  await relay.close();
});

/** Connect as a server on a channel of its own: 101, or the status it was refused with. */
const connect = (from: string, at = relay.url): Promise<number> =>
  new Promise((resolve, reject) => {
    const channel = channelFor(generateServerIdentity().publicKey);
    const ws = new WebSocket(`${at}/v1/connect?channel=${channel}&role=server`, {
      headers: { 'x-forwarded-for': from },
    });
    held.push(ws);
    ws.on('open', () => resolve(101));
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    ws.on('error', reject);
  });

async function untilRefused(ask: () => Promise<number>): Promise<number[]> {
  const answers: number[] = [];
  while (!answers.includes(429) && answers.length < 600)
    answers.push(...(await Promise.all(Array.from({ length: 30 }, ask))));
  expect(answers).toContain(429);
  return answers;
}

it('refuses an address that keeps connecting as a server, each time on a new channel', async () => {
  const answers = await untilRefused(() => connect('203.0.113.7'));
  // 120 a minute, and one new minute may begin while this runs.
  expect(answers.filter((a) => a === 101).length).toBeLessThanOrEqual(240);
  if (!external) expect(await connect('203.0.113.8')).toBe(101);
}, 60_000);

it('counts a slot claim it refuses, so nobody has it check signatures without end', async () => {
  const claim = async (): Promise<number> =>
    (await fetch(`${relay.httpUrl}/v1/pair-slot`, { method: 'PUT', body: '{}' })).status;
  const answers = await untilRefused(claim);
  // 30 a minute, and one new minute may begin while this runs.
  expect(answers.filter((a) => a === 400).length).toBeLessThanOrEqual(60);
}, 60_000);

it.skipIf(external)(
  'believes the named header from a proxy on this machine alone, and counts anyone else by its own address',
  async () => {
    const own = Object.values(networkInterfaces())
      .flat()
      .find((i) => i?.family === 'IPv4' && !i.internal)?.address;
    if (own === undefined) throw new Error('this test needs a network address besides loopback');
    for (const trustedProxy of ['x-forwarded-for', undefined] as const) {
      const open = await createRelayServer({
        port: 0,
        connectsPerMinute: 1,
        ...(trustedProxy ? { trustedProxy } : {}),
      });
      const at = `ws://${own}:${open.port}`;
      expect(await connect('203.0.113.1', at)).toBe(101);
      expect(await connect('203.0.113.2', at)).toBe(429);
      await open.close();
    }
  },
);

it.skipIf(external)(
  'forgets the longest counted address rather than refuse a new one',
  async () => {
    await relay.close();
    relay = await startRelay({
      trustedProxy: 'x-forwarded-for',
      connectsPerMinute: 1,
      maxCountedAddresses: 2,
    });
    for (const from of ['203.0.113.1', '203.0.113.2', '203.0.113.3'])
      expect(await connect(from)).toBe(101);
    expect(await connect('203.0.113.3')).toBe(429);
    expect(await connect('203.0.113.1')).toBe(101);
  },
);
