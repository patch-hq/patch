import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { ed25519 } from '@noble/curves/ed25519';
import {
  channelFor,
  generateServerIdentity,
  toBase64Url,
  type ServerIdentity,
} from '../src/crypto.js';
import { budget, external, serverOnline, startRelay, type TestRelay } from './target.js';

let relay: TestRelay;
let base: string;

beforeEach(async () => {
  relay = await startRelay({ maxClientsPerChannel: 3, trustedProxy: 'x-forwarded-for' });
  base = relay.url;
});
afterEach(async () => {
  await relay.close();
});

/** A socket that records everything it is sent from the moment it is created. */
class Tape {
  readonly texts: Record<string, unknown>[] = [];
  readonly binaries: Uint8Array[] = [];
  closed: { code: number; reason: string } | null = null;
  constructor(readonly ws: WebSocket) {
    ws.on('message', (data: Buffer, isBinary: boolean) => {
      if (isBinary) this.binaries.push(new Uint8Array(data));
      else this.texts.push(JSON.parse(data.toString()) as Record<string, unknown>);
    });
    ws.on('close', (code: number, reason: Buffer) => {
      this.closed = { code, reason: reason.toString() };
    });
  }
  async until<T>(pick: () => T | undefined, ms = 2000): Promise<T> {
    const end = Date.now() + budget(ms);
    for (;;) {
      const v = pick();
      if (v !== undefined) return v;
      if (Date.now() > end) throw new Error('timed out waiting on the tape');
      await new Promise((r) => setTimeout(r, 5));
    }
  }
  text(type: string): Promise<Record<string, unknown>> {
    return this.until(() => this.texts.find((t) => t['type'] === type));
  }
  closedWith(ms?: number): Promise<{ code: number; reason: string }> {
    return this.until(() => this.closed ?? undefined, ms);
  }
}

const open = (url: string, headers: Record<string, string> = {}): Tape =>
  new Tape(new WebSocket(url, { headers }));

async function connectServer(
  id: ServerIdentity = generateServerIdentity(),
): Promise<{ id: ServerIdentity; tape: Tape }> {
  const channel = channelFor(id.publicKey);
  const tape = open(`${base}/v1/connect?channel=${channel}&role=server`);
  const challenge = await tape.text('challenge');
  const sig = ed25519.sign(
    new TextEncoder().encode(`patch-relay-v1|${channel}|${String(challenge['nonce'])}`),
    id.secretKey,
  );
  tape.ws.send(
    JSON.stringify({
      type: 'hello',
      publicKey: toBase64Url(id.publicKey),
      signature: toBase64Url(sig),
    }),
  );
  await tape.text('ready');
  return { id, tape };
}

describe('a server joining its channel', () => {
  it('proves it holds the key the channel is named for', async () => {
    const { id, tape } = await connectServer();
    expect(tape.closed).toBeNull();
    expect(await serverOnline(base, channelFor(id.publicKey))).toBe(true);
    if (relay.local) expect(relay.local.stats().servers).toBe(1);
  });

  it('is refused if it signs with a different key — nobody else can squat a channel', async () => {
    const owner = generateServerIdentity();
    const squatter = generateServerIdentity();
    const channel = channelFor(owner.publicKey);
    const tape = open(`${base}/v1/connect?channel=${channel}&role=server`);
    const challenge = await tape.text('challenge');
    const sig = ed25519.sign(
      new TextEncoder().encode(`patch-relay-v1|${channel}|${String(challenge['nonce'])}`),
      squatter.secretKey,
    );
    tape.ws.send(
      JSON.stringify({
        type: 'hello',
        publicKey: toBase64Url(squatter.publicKey),
        signature: toBase64Url(sig),
      }),
    );
    expect((await tape.closedWith()).code).toBe(4401);
    expect(await serverOnline(base, channel)).toBe(false);
    if (relay.local) expect(relay.local.stats().servers).toBe(0);
  });

  it('is refused if it replays a signature made for another challenge', async () => {
    const id = generateServerIdentity();
    const channel = channelFor(id.publicKey);
    const tape = open(`${base}/v1/connect?channel=${channel}&role=server`);
    await tape.text('challenge');
    const old = ed25519.sign(
      new TextEncoder().encode(`patch-relay-v1|${channel}|some-other-nonce`),
      id.secretKey,
    );
    tape.ws.send(
      JSON.stringify({
        type: 'hello',
        publicKey: toBase64Url(id.publicKey),
        signature: toBase64Url(old),
      }),
    );
    expect((await tape.closedWith()).code).toBe(4401);
  });

  it('stays connected while it answers the liveness pings', async () => {
    // The local relay's pinger only: an external relay keeps its own schedule.
    if (external) return;
    const pinging = await startRelay({ pingIntervalMs: 50 });
    const id = generateServerIdentity();
    const channel = channelFor(id.publicKey);
    const tape = open(`${pinging.url}/v1/connect?channel=${channel}&role=server`);
    const challenge = await tape.text('challenge');
    const sig = ed25519.sign(
      new TextEncoder().encode(`patch-relay-v1|${channel}|${String(challenge['nonce'])}`),
      id.secretKey,
    );
    tape.ws.send(
      JSON.stringify({
        type: 'hello',
        publicKey: toBase64Url(id.publicKey),
        signature: toBase64Url(sig),
      }),
    );
    await tape.text('ready');
    // `ws` answers every ping with a pong by itself; several intervals go by.
    await new Promise((r) => setTimeout(r, 400));
    expect(tape.closed).toBeNull();
    expect(pinging.local?.stats().servers).toBe(1);
    await pinging.close();
  });

  it('is refused if it never answers the challenge', async () => {
    // An external relay has the timeout it was deployed with; a local one is made quick.
    const quick = external ? relay : await startRelay({ helloTimeoutMs: 50 });
    const channel = channelFor(generateServerIdentity().publicKey);
    const tape = open(`${quick.url}/v1/connect?channel=${channel}&role=server`);
    await tape.text('challenge');
    expect((await tape.closedWith(quick.limits.helloTimeoutMs + 2000)).code).toBe(4408);
    if (quick !== relay) await quick.close();
  }, 30_000);

  it('is replaced by a newer connection from the same server, which wins the channel', async () => {
    const first = await connectServer();
    const second = await connectServer(first.id);
    expect((await first.tape.closedWith()).code).toBe(4409);
    expect(second.tape.closed).toBeNull();
    expect(await serverOnline(base, channelFor(first.id.publicKey))).toBe(true);
    if (relay.local) expect(relay.local.stats().servers).toBe(1);
  });
});

describe('a client reaching a server', () => {
  it('is told the server is offline when nothing holds the channel', async () => {
    const tape = open(
      `${base}/v1/connect?channel=${channelFor(generateServerIdentity().publicKey)}&role=client`,
    );
    expect((await tape.closedWith()).code).toBe(4404);
  });

  it('is announced to the server, and bytes flow both ways, labelled so clients cannot mix', async () => {
    const { id, tape: server } = await connectServer();
    const channel = channelFor(id.publicKey);
    // One after the other, so the first "open" is a's even across the internet.
    const a = open(`${base}/v1/connect?channel=${channel}&role=client`);
    await a.text('ready');
    await server.text('open');
    const b = open(`${base}/v1/connect?channel=${channel}&role=client`);
    await b.text('ready');
    const opens = await server.until(() =>
      server.texts.filter((t) => t['type'] === 'open').length === 2
        ? server.texts.filter((t) => t['type'] === 'open')
        : undefined,
    );
    const [ca, cb] = opens.map((o) => o['cid'] as number) as [number, number];
    expect(ca).not.toBe(cb);

    a.ws.send(Uint8Array.of(1, 2, 3));
    b.ws.send(Uint8Array.of(9, 9));
    await server.until(() => (server.binaries.length === 2 ? true : undefined));
    const byCid = new Map(
      server.binaries.map((f) => [
        new DataView(f.buffer, f.byteOffset).getUint32(0),
        Array.from(f.slice(4)),
      ]),
    );
    expect(byCid.get(ca)).toEqual([1, 2, 3]);
    expect(byCid.get(cb)).toEqual([9, 9]);

    const frame = new Uint8Array(6);
    new DataView(frame.buffer).setUint32(0, cb);
    frame.set([7, 7], 4);
    server.ws.send(frame);
    await b.until(() => (b.binaries.length ? true : undefined));
    expect(Array.from(b.binaries[0]!)).toEqual([7, 7]);
    expect(a.binaries).toHaveLength(0);
  });

  it('is known by its address when it reconnects, which no server is told or can match with another', async () => {
    /** What `server` is told of a new device. The Worker sees this machine's own address, whatever `ip` says. */
    const arrive = async (
      server: { id: ServerIdentity; tape: Tape },
      ip = '',
    ): Promise<{ from: unknown; device: Tape }> => {
      const before = server.tape.texts.length;
      const device = open(
        `${base}/v1/connect?channel=${channelFor(server.id.publicKey)}&role=client`,
        { 'x-forwarded-for': `192.0.2.1, ${ip}` },
      );
      await device.text('ready');
      const told = await server.tape.until(() =>
        server.tape.texts.slice(before).find((t) => t['type'] === 'open'),
      );
      return { from: told['from'], device };
    };
    const server = await connectServer();
    const first = await arrive(server, '203.0.113.5');
    expect(first.from).toMatch(/^[\w-]{22}$/);
    first.device.ws.close();
    await server.tape.text('close');
    expect((await arrive(server, '203.0.113.5')).from).toBe(first.from);

    // The server's own newer connection is told the same of the device still here.
    const again = await connectServer(server.id);
    expect((await again.tape.text('open'))['from']).toBe(first.from);

    const other = await connectServer();
    expect((await arrive(other, '203.0.113.5')).from).not.toBe(first.from);
    if (external) return;
    expect((await arrive(again, '203.0.113.6')).from).not.toBe(first.from);
    // The proxy named no one, so nothing is said rather than the proxy's own address.
    expect((await arrive(other)).from).toBeUndefined();
  });

  it('tells the server when a client leaves, and the client when the server closes it', async () => {
    const { id, tape: server } = await connectServer();
    const channel = channelFor(id.publicKey);
    const c = open(`${base}/v1/connect?channel=${channel}&role=client`);
    await c.text('ready');
    const cid = (await server.text('open'))['cid'] as number;
    server.ws.send(JSON.stringify({ type: 'close', cid }));
    expect((await c.closedWith()).code).toBe(4410);
    const d = open(`${base}/v1/connect?channel=${channel}&role=client`);
    await d.text('ready');
    d.ws.close();
    const closed = await server.until(() =>
      server.texts.find((t) => t['type'] === 'close' && t['cid'] !== cid),
    );
    expect(closed['type']).toBe('close');
  });

  it('is dropped when its server goes away', async () => {
    const { id, tape: server } = await connectServer();
    const c = open(`${base}/v1/connect?channel=${channelFor(id.publicKey)}&role=client`);
    await c.text('ready');
    server.ws.close();
    expect((await c.closedWith()).code).toBe(4503);
  });

  it('is refused beyond the per-channel limit', async () => {
    const { id } = await connectServer();
    const channel = channelFor(id.publicKey);
    const held = Array.from({ length: relay.limits.maxClientsPerChannel }, () =>
      open(`${base}/v1/connect?channel=${channel}&role=client`),
    );
    for (const h of held) await h.text('ready');
    const over = open(`${base}/v1/connect?channel=${channel}&role=client`);
    expect((await over.closedWith()).code).toBe(4429);
  });

  it('is dropped for a frame larger than the limit', async () => {
    const { id } = await connectServer();
    const c = open(`${base}/v1/connect?channel=${channelFor(id.publicKey)}&role=client`);
    await c.text('ready');
    c.ws.send(new Uint8Array(relay.limits.maxMessageBytes + 1));
    expect((await c.closedWith()).code).toBe(1009);
  });

  it('cannot talk to the server in text: only the relay speaks control', async () => {
    const { id, tape: server } = await connectServer();
    const c = open(`${base}/v1/connect?channel=${channelFor(id.publicKey)}&role=client`);
    await c.text('ready');
    c.ws.send(JSON.stringify({ type: 'open', cid: 99 }));
    expect((await c.closedWith()).code).toBe(4400);
    expect(server.texts.filter((t) => t['type'] === 'open' && t['cid'] === 99)).toHaveLength(0);
  });
});

// Read from inside the relay, or set smaller than it is deployed with: the Node relay's alone.
describe.skipIf(external)('what the relay holds for a socket that is not reading', () => {
  const MiB = 1024 * 1024;
  const frame = new Uint8Array(64 * 1024);

  it('reads a device no faster than its server takes what it sends, and loses none of it', async () => {
    await relay.close();
    let taken = 0;
    relay = await startRelay({
      onFrame: (f) => (taken += f.from === 'client' ? f.bytes.length : 0),
    });
    base = relay.url;
    const { id, tape: server } = await connectServer();
    const device = open(`${base}/v1/connect?channel=${channelFor(id.publicKey)}&role=client`);
    await device.text('ready');
    server.ws.pause();
    const sent = 64 * MiB;
    for (let n = 0; n < sent; n += frame.length) device.ws.send(frame);
    for (let was = -1; was !== taken; ) {
      was = taken;
      await new Promise((r) => setTimeout(r, 500));
    }
    // The backlog, and what the system's own buffers take.
    expect(taken).toBeLessThan(32 * MiB);
    server.ws.resume();
    await server.until(
      () => (server.binaries.length === sent / frame.length ? true : undefined),
      20_000,
    );
  }, 40_000);

  it('drops the one with the most waiting once it holds too much, and no other', async () => {
    await relay.close();
    relay = await startRelay({ maxWaitingBytes: 4 * MiB });
    base = relay.url;
    const { id, tape: server } = await connectServer();
    const join = async (): Promise<Tape> => {
      const tape = open(`${base}/v1/connect?channel=${channelFor(id.publicKey)}&role=client`);
      await tape.text('ready');
      return tape;
    };
    const stalled = await join();
    const reading = await join();
    const [first, second] = await server.until(() => {
      const cids = server.texts.filter((t) => t['type'] === 'open').map((t) => t['cid'] as number);
      return cids.length === 2 ? cids : undefined;
    });
    const to = (cid: number, bytes: Uint8Array): void => {
      const framed = Buffer.alloc(4 + bytes.length);
      framed.writeUInt32BE(cid, 0);
      framed.set(bytes, 4);
      server.ws.send(framed);
    };
    stalled.ws.pause();
    for (let n = 0; n < 64 * MiB; n += frame.length) to(first!, frame);
    expect((await server.text('close'))['cid']).toBe(first);
    to(second!, Uint8Array.of(7));
    await reading.until(() => (reading.binaries.length ? true : undefined));
    expect(reading.closed).toBeNull();
    stalled.ws.terminate();
  }, 40_000);
});

describe('the endpoint', () => {
  it('answers /healthz', async () => {
    const res = await fetch(`${relay.httpUrl}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
  });

  it('refuses anything that is not a well-formed connect', async () => {
    const bad = open(`${base}/v1/connect?channel=x&role=wizard`);
    expect((await bad.closedWith()).code).toBe(4400);
    const worse = new WebSocket(`${base}/elsewhere`);
    const failed = await new Promise<boolean>((resolve) => {
      worse.on('error', () => resolve(true));
      worse.on('open', () => resolve(false));
    });
    expect(failed).toBe(true);
  });
});
