// The pairing-slot directory (spec/10 § Surface linking), driven over HTTP the
// way a server and a device drive it, so the same file runs against the Node
// relay and, through packages/relay-worker/test/run.mjs, the Worker.

import { connect } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { countedAddress } from '../src/address.js';
import { channelFor, generateServerIdentity, toBase64Url } from '../src/crypto.js';
import {
  claimPairSlot,
  lookupPairSlot,
  PAIR_SLOT_MAX_SERVERS,
  relayHttpUrl,
  signPairSlot,
} from '../src/pair-slots.js';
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

it('drops a claimed address on the asking device, unless the relay it asked is there too', async () => {
  const own = ['http://127.0.0.1:3970', 'https://127.1', 'https://localhost', 'https://[::1]'];
  const listed = ['https://patch.example.test', ...own].map((server) => ({
    server,
    serverKey: 'k',
  }));
  const answer = (): Promise<Response> =>
    Promise.resolve(Response.json({ servers: [], direct: listed }));
  const found = await lookupPairSlot('wss://relay.example.test', 'ABC', answer);
  expect(found.direct).toEqual(listed.slice(0, 1));
  expect((await lookupPairSlot('ws://127.0.0.1:1', 'ABC', answer)).direct).toEqual(listed);
});

it("drops a claimed address on the asking device's network, and claims none there", async () => {
  const near = [
    'https://192.168.1.1',
    'https://10.0.0.5:8443',
    'https://172.20.0.2',
    'https://169.254.169.254',
    'https://100.100.4.4',
    'https://[fd00::1]',
    'https://[fe80::1]',
    'https://[::ffff:192.168.1.1]',
    'https://router',
    'https://nas.local',
    'https://vault.corp.internal',
  ];
  const far = ['https://patch.example.test', 'https://172.32.0.1', 'https://[2001:db8::1]'];
  const listed = [...far, ...near].map((server) => ({ server, serverKey: 'k' }));
  const answer = (): Promise<Response> =>
    Promise.resolve(Response.json({ servers: [], direct: listed }));
  const found = await lookupPairSlot('wss://relay.example.test', 'ABC', answer);
  expect(found.direct.map((d) => d.server)).toEqual(far);
  expect((await lookupPairSlot('wss://relay.lan', 'ABC', answer)).direct).toEqual(listed);
  await expect(
    claimPairSlot(
      'wss://relay.example.test',
      generateServerIdentity(),
      'ABC',
      soon(),
      fetch,
      near[0],
    ),
  ).rejects.toThrow(/on your own network/);
});

it('counts a whole IPv6 site as one claimant, whichever of its networks it claims from', () => {
  expect(countedAddress('2001:db8:1:ffff::1', 48)).toBe(countedAddress('2001:db8:1:2::1', 48));
  expect(countedAddress('2001:db8:2::1', 48)).not.toBe(countedAddress('2001:db8:1::1', 48));
  expect(countedAddress('::ffff:203.0.113.9', 48)).toBe('203.0.113.9');
});

describe('pairing-slot directory', () => {
  it('tells a device which server holds a slot: its channel and public key, nothing else', async () => {
    const server = generateServerIdentity();
    const slot = randomSlot();
    await claimPairSlot(relay.url, server, slot, soon());
    const found = (await lookupPairSlot(relay.url, slot)).servers;
    expect(found).toContainEqual({
      channel: channelFor(server.publicKey),
      serverKey: toBase64Url(server.publicKey),
    });
  });

  it('tells a device a public server by address and key, apart from the relayed ones', async () => {
    const direct = generateServerIdentity();
    const relayed = generateServerIdentity();
    const slot = randomSlot();
    await claimPairSlot(relay.url, direct, slot, soon(), fetch, 'https://patch.example.test');
    await claimPairSlot(relay.url, relayed, slot, soon());
    const found = await lookupPairSlot(relay.url, slot);
    expect(found.direct).toEqual([
      { server: 'https://patch.example.test', serverKey: toBase64Url(direct.publicKey) },
    ]);
    expect(found.servers).toEqual([
      { channel: channelFor(relayed.publicKey), serverKey: toBase64Url(relayed.publicKey) },
    ]);
  });

  it('answers the old shape too: a client from before public slots reads only `servers`', async () => {
    const direct = generateServerIdentity();
    const slot = randomSlot();
    await claimPairSlot(relay.url, direct, slot, soon(), fetch, 'https://patch.example.test');
    const raw = (await (await fetch(`${relayHttpUrl(relay.url)}/v1/pair-slot/${slot}`)).json()) as {
      servers: unknown[];
    };
    expect(raw.servers).toEqual([]);
  });

  // The Worker reads a request whole, at its platform's own limit.
  it.skipIf(external)('stops reading a claim that is longer than one', async () => {
    const { port, hostname } = new URL(relayHttpUrl(relay.url));
    const socket = connect(Number(port), hostname);
    let answer = '';
    socket.on('data', (d) => (answer += String(d))).on('error', () => undefined);
    socket.write(
      `PUT /v1/pair-slot HTTP/1.1\r\nhost: x\r\ncontent-length: 25000000\r\n\r\n${'x'.repeat(4096)}`,
    );
    await new Promise((r) => socket.once('close', r));
    expect(answer).toMatch(/^HTTP\/1\.1 413 /);
  });

  it('refuses a public address that is not https, has a path, or was not signed', async () => {
    const server = generateServerIdentity();
    const slot = randomSlot();
    const put = (body: unknown): Promise<Response> =>
      fetch(`${relayHttpUrl(relay.url)}/v1/pair-slot`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    for (const bad of [
      'http://patch.example.test',
      'https://patch.example.test/app',
      'https://user:pw@patch.example.test',
      'ftp://patch.example.test',
      'nonsense',
    ]) {
      expect((await put(signPairSlot(server, slot, soon(), bad))).status).toBe(400);
    }
    // The address is part of what is signed: swapping it after signing is refused.
    const signed = signPairSlot(server, slot, soon(), 'https://patch.example.test');
    expect((await put({ ...signed, server: 'https://elsewhere.example.test' })).status).toBe(400);
    expect((await put({ ...signed, server: undefined })).status).toBe(400);
    expect((await put(signed)).status).toBe(204);
  });

  it('knows nothing of a slot nobody holds', async () => {
    expect(await lookupPairSlot(relay.url, randomSlot())).toEqual({ servers: [], direct: [] });
  });

  it('lists two servers that hold the same slot, so the device can try both', async () => {
    const a = generateServerIdentity();
    const b = generateServerIdentity();
    const slot = randomSlot();
    await claimPairSlot(relay.url, a, slot, soon());
    await claimPairSlot(relay.url, b, slot, soon());
    const channels = (await lookupPairSlot(relay.url, slot)).servers.map((s) => s.channel);
    expect(channels).toEqual(
      expect.arrayContaining([channelFor(a.publicKey), channelFor(b.publicKey)]),
    );
  });

  it('never pushes a held claim out: a full slot refuses the next server', async () => {
    const mine = generateServerIdentity();
    const slot = randomSlot();
    await claimPairSlot(relay.url, mine, slot, soon());
    for (let i = 0; i < PAIR_SLOT_MAX_SERVERS - 1; i++) {
      await claimPairSlot(relay.url, generateServerIdentity(), slot, soon());
    }
    await expect(claimPairSlot(relay.url, generateServerIdentity(), slot, soon())).rejects.toThrow(
      /HTTP 409/,
    );
    await claimPairSlot(relay.url, mine, slot, soon()); // its own claim, renewed
    const held = (await lookupPairSlot(relay.url, slot)).servers;
    expect(held.map((s) => s.channel)).toContain(channelFor(mine.publicKey));
  });

  it.skipIf(external)('refuses an address that claims too many slots in a minute', async () => {
    await relay.close();
    relay = await startRelay({ slotClaimsPerMinute: 2 });
    const server = generateServerIdentity();
    await claimPairSlot(relay.url, server, randomSlot(), soon());
    await claimPairSlot(relay.url, server, randomSlot(), soon());
    await expect(claimPairSlot(relay.url, server, randomSlot(), soon())).rejects.toThrow(
      /HTTP 429/,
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

  it('slows someone who keeps asking, though they ask for another slot each time', async () => {
    const ask = async (): Promise<number> =>
      (await fetch(`${relayHttpUrl(relay.url)}/v1/pair-slot/${randomSlot()}`)).status;
    const statuses: number[] = [];
    while (!statuses.includes(429) && statuses.length < 600)
      statuses.push(...(await Promise.all(Array.from({ length: 35 }, ask))));
    expect(statuses).toContain(429);
    // The Worker allows 60 a minute, and one new minute may begin while this runs.
    const most = external ? 120 : 5;
    expect(statuses.filter((s) => s === 200).length).toBeLessThanOrEqual(most);
  });

  it.skipIf(external)('forgets a slot when it expires', async () => {
    let t = Date.now();
    await relay.close();
    relay = await startRelay({ now: () => t });
    const server = generateServerIdentity();
    await claimPairSlot(relay.url, server, 'ABC', t + 1000);
    expect((await lookupPairSlot(relay.url, 'ABC')).servers).toHaveLength(1);
    t += 2000;
    expect(await lookupPairSlot(relay.url, 'ABC')).toEqual({ servers: [], direct: [] });
  });
});
