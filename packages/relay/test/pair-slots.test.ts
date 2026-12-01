// The pairing-slot directory (spec/10 § Surface linking), driven over HTTP the
// way a server and a device drive it, so the same file runs against the Node
// relay and, through packages/relay-worker/test/run.mjs, the Worker.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { channelFor, generateServerIdentity, toBase64Url } from '../src/crypto.js';
import { claimPairSlot, lookupPairSlot, relayHttpUrl, signPairSlot } from '../src/pair-slots.js';
import { external, startRelay, type TestRelay } from './target.js';

let relay: TestRelay;
beforeEach(async () => {
  relay = await startRelay({ slotLookupsPerMinute: 5 });
});
afterEach(async () => {
  await relay.close();
});

const soon = (): number => Date.now() + 5 * 60 * 1000;
// Slots are random per test so a shared external relay never sees two tests collide.
const alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const randomSlot = (): string =>
  Array.from({ length: 3 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');

describe('pairing-slot directory', () => {
  it('tells a device which server holds a slot: its channel and public key, nothing else', async () => {
    const server = generateServerIdentity();
    const slot = randomSlot();
    await claimPairSlot(relay.url, server, slot, soon());
    const found = await lookupPairSlot(relay.url, slot);
    expect(found).toContainEqual({
      channel: channelFor(server.publicKey),
      serverKey: toBase64Url(server.publicKey),
    });
  });

  it('knows nothing of a slot nobody holds', async () => {
    expect(await lookupPairSlot(relay.url, randomSlot())).toHaveLength(0);
  });

  it('lists two servers that hold the same slot, so the device can try both', async () => {
    const a = generateServerIdentity();
    const b = generateServerIdentity();
    const slot = randomSlot();
    await claimPairSlot(relay.url, a, slot, soon());
    await claimPairSlot(relay.url, b, slot, soon());
    const channels = (await lookupPairSlot(relay.url, slot)).map((s) => s.channel);
    expect(channels).toEqual(
      expect.arrayContaining([channelFor(a.publicKey), channelFor(b.publicKey)]),
    );
  });

  it('refuses a claim signed by someone else, an expiry too far out, and a bad slot', async () => {
    const server = generateServerIdentity();
    const slot = randomSlot();
    const put = (body: unknown): Promise<Response> =>
      fetch(`${relayHttpUrl(relay.url)}/v1/pair-slot`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const good = signPairSlot(server, slot, soon());
    expect(
      (
        await put({
          ...good,
          signature: signPairSlot(generateServerIdentity(), slot, soon()).signature,
        })
      ).status,
    ).toBe(400);
    expect((await put({ ...good, slot: slot === 'AAA' ? 'BBB' : 'AAA' })).status).toBe(400);
    expect((await put(signPairSlot(server, slot, Date.now() + 3_600_000))).status).toBe(400);
    expect((await put(signPairSlot(server, 'AAI', soon()))).status).toBe(400);
    expect((await put(signPairSlot(server, slot, Date.now() - 1000))).status).toBe(400);
    expect((await put('nonsense')).status).toBe(400);
  });

  it('refuses a lookup of something that is not a slot', async () => {
    const res = await fetch(`${relayHttpUrl(relay.url)}/v1/pair-slot/lowercase`);
    expect(res.status).toBe(400);
  });

  it('slows someone who keeps asking', async () => {
    const slot = randomSlot();
    const asks = [];
    for (let i = 0; i < 70; i++)
      asks.push(fetch(`${relayHttpUrl(relay.url)}/v1/pair-slot/${slot}`));
    const statuses = (await Promise.all(asks)).map((r) => r.status);
    expect(statuses).toContain(429);
    expect(statuses.filter((s) => s === 200).length).toBeLessThanOrEqual(external ? 60 : 5);
  });

  it.skipIf(external)('forgets a slot when it expires', async () => {
    let t = Date.now();
    await relay.close();
    relay = await startRelay({ now: () => t });
    const server = generateServerIdentity();
    await claimPairSlot(relay.url, server, 'ABC', t + 1000);
    expect(await lookupPairSlot(relay.url, 'ABC')).toHaveLength(1);
    t += 2000;
    expect(await lookupPairSlot(relay.url, 'ABC')).toHaveLength(0);
  });
});
