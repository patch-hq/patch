// Serving one blob's bytes (spec/04 § History — blobs).
//
// The server's half is a gate and a relay: check the sha's shape, find which
// host owns the chat, refuse one that is offline, round-trip exactly one
// `patch.blob.request` to THAT host, and turn its answer (or its silence)
// into an HTTP status with the right caching. The host half — what is
// actually on disk — is covered in packages/host/test/chat-log.test.ts.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import type { WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { BLOB_TIMEOUT_MS } from '../src/blob-routes.js';

type Req = Extract<WireEvent, { type: 'patch.blob.request' }>;
type Res = Extract<WireEvent, { type: 'patch.blob.response' }>;

const SHA = 'a'.repeat(64);
const PAYLOAD = Buffer.from('tool output nobody has opened yet');

/** A host link whose host answers blob requests with `respond`. */
class FakeBlobHost extends InProcessHostLink {
  readonly asked: Req[] = [];
  constructor(
    private readonly respond: (event: Req) => Omit<Res, 'type' | 'requestId' | 'hostId'> | null,
    private readonly answerAs?: string,
  ) {
    super();
  }
  override sendTo(hostId: string, surfaceId: string, event: WireEvent): boolean {
    const sent = super.sendTo(hostId, surfaceId, event);
    if (event.type !== 'patch.blob.request' || !sent) return sent;
    this.asked.push(event);
    const r = this.respond(event);
    if (r === null) return sent; // never answers
    const from = this.answerAs ?? hostId;
    this.emit(
      { type: 'patch.blob.response', requestId: event.requestId, hostId: from, ...r },
      from,
    );
    return sent;
  }
}

/** The route looks the chat up before it asks, so the clock only starts once the host has been asked. */
async function untilAsked(link: FakeBlobHost): Promise<void> {
  while (link.asked.length === 0) await new Promise((resolve) => setImmediate(resolve));
}

describe('blob routes', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-blob-routes-'));
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  async function boot(link: InProcessHostLink, opts: { withChat?: boolean } = {}) {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(33));
    // A registry per boot: a test that boots twice must not inherit the first
    // account, which `Registry.load` would refuse as a conflict.
    const registry = Registry.load(mkdtempSync(join(dir, 'reg-')));
    registry.bootstrapAccount({ keypair: user });
    registry.setDaemonKey({ hostId: 'd1', publicKey: user.publicKey, issuedAt: 1 });
    const built = await buildAll({ logger: false, registry, hostLink: link });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf',
      surfaceKind: 'web',
      label: 'web',
    });
    registry.upsertSurface({ surfaceId: 'srf', surfaceKind: 'web', label: 'web', issuedAt: 1 });
    const auth = { authorization: `Bearer ${jwt}` };
    if (opts.withChat !== false) {
      await link.emit({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/tmp/chat' });
      await built.chatState.settled();
    }
    return Object.assign(built, { auth });
  }

  it('refuses a link or a credential that is not good for it, without asking the host', async () => {
    const link = new InProcessHostLink();
    const built = await boot(link);
    const url = `/api/chats/c1/blob/${SHA}`;
    for (const ask of [
      { url: `${url}?link=forged` },
      { url, headers: { authorization: 'Bearer forged' } },
    ]) {
      const res = await built.app.inject({ method: 'GET', ...ask });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: 'unauthenticated' });
    }
    expect(link.sent.filter((s) => s.event.type === 'patch.blob.request')).toEqual([]);
  });

  it('serves the bytes with their own type, cached forever because the sha is the content', async () => {
    const link = new FakeBlobHost(() => ({
      ok: true,
      mime: 'image/png',
      data: PAYLOAD.toString('base64'),
    }));
    const built = await boot(link);
    const res = await built.app.inject({
      method: 'GET',
      headers: built.auth,
      url: `/api/chats/c1/blob/${SHA}`,
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(res.rawPayload.equals(PAYLOAD)).toBe(true);
    // Addressed to the host that owns the chat, carrying the chat it is for.
    expect(link.asked).toHaveLength(1);
    expect(link.asked[0]!.sha).toBe(SHA);
    expect(link.asked[0]!.chatId).toBe('c1');
    expect(link.asked[0]!.hostId).toBe('d1');
  });

  it('refuses a bare address: a picture is fetched by a link made for it', async () => {
    const link = new FakeBlobHost(() => ({ ok: true, mime: 'image/png', data: 'AA==' }));
    const built = await boot(link);
    const res = await built.app.inject({ method: 'GET', url: `/api/chats/c1/blob/${SHA}` });
    expect(res.statusCode).toBe(401);
    expect(link.asked).toHaveLength(0);
  });

  it('?w= serves a smaller copy of a still image; without it the original comes back untouched', async () => {
    const big = await sharp({
      create: { width: 2000, height: 1000, channels: 3, background: '#c33' },
    })
      .png()
      .toBuffer();
    const link = new FakeBlobHost(() => ({
      ok: true,
      mime: 'image/png',
      data: big.toString('base64'),
    }));
    const built = await boot(link);

    const thumb = await built.app.inject({
      method: 'GET',
      headers: built.auth,
      url: `/api/chats/c1/blob/${SHA}?w=480`,
    });
    expect(thumb.statusCode).toBe(200);
    expect(thumb.headers['content-type']).toBe('image/png');
    expect(thumb.headers['content-length']).toBe(String(thumb.rawPayload.byteLength));
    const meta = await sharp(thumb.rawPayload).metadata();
    expect(meta.width).toBe(480);
    expect(meta.height).toBe(240);

    const full = await built.app.inject({
      method: 'GET',
      headers: built.auth,
      url: `/api/chats/c1/blob/${SHA}`,
    });
    expect(full.rawPayload.equals(big)).toBe(true);
  });

  it('?w= never enlarges, leaves non-images alone, and rejects a bad width', async () => {
    const small = await sharp({
      create: { width: 100, height: 50, channels: 3, background: '#3c3' },
    })
      .jpeg()
      .toBuffer();
    const smallBuilt = await boot(
      new FakeBlobHost(() => ({ ok: true, mime: 'image/jpeg', data: small.toString('base64') })),
    );
    const up = await smallBuilt.app.inject({
      method: 'GET',
      headers: smallBuilt.auth,
      url: `/api/chats/c1/blob/${SHA}?w=960`,
    });
    expect((await sharp(up.rawPayload).metadata()).width).toBe(100);

    const textBuilt = await boot(
      new FakeBlobHost(() => ({
        ok: true,
        mime: 'text/plain',
        data: PAYLOAD.toString('base64'),
      })),
    );
    const text = await textBuilt.app.inject({
      method: 'GET',
      headers: textBuilt.auth,
      url: `/api/chats/c1/blob/${SHA}?w=480`,
    });
    expect(text.rawPayload.equals(PAYLOAD)).toBe(true);

    for (const w of ['abc', '0', '5', '99999', '-1']) {
      const bad = await textBuilt.app.inject({
        method: 'GET',
        headers: textBuilt.auth,
        url: `/api/chats/c1/blob/${SHA}?w=${w}`,
      });
      expect(bad.statusCode, `w=${w}`).toBe(400);
    }
  });

  it('?w= refuses an image with too many pixels to decode; the original is still served', async () => {
    const bomb = await sharp({
      create: { width: 9000, height: 6000, channels: 3, background: '#c33' },
    })
      .png()
      .toBuffer();
    const built = await boot(
      new FakeBlobHost(() => ({ ok: true, mime: 'image/png', data: bomb.toString('base64') })),
    );
    const url = `/api/chats/c1/blob/${SHA}`;
    const thumb = await built.app.inject({
      method: 'GET',
      headers: built.auth,
      url: `${url}?w=480`,
    });
    expect(thumb.statusCode).toBe(413);
    expect(thumb.json()).toMatchObject({ error: 'too_large' });

    const full = await built.app.inject({ method: 'GET', headers: built.auth, url });
    expect(full.statusCode).toBe(200);
    expect(full.rawPayload.equals(bomb)).toBe(true);
  });

  it('?w= on a truncated jpeg answers 422, not a server error; the original is still served', async () => {
    const whole = await sharp({
      create: { width: 600, height: 600, channels: 3, background: '#39c' },
    })
      .jpeg()
      .toBuffer();
    const torn = whole.subarray(0, 300);
    const built = await boot(
      new FakeBlobHost(() => ({ ok: true, mime: 'image/jpeg', data: torn.toString('base64') })),
    );
    const url = `/api/chats/c1/blob/${SHA}`;
    const thumb = await built.app.inject({
      method: 'GET',
      headers: built.auth,
      url: `${url}?w=480`,
    });
    expect(thumb.statusCode).toBe(422);
    expect(thumb.json()).toMatchObject({ error: 'unreadable_image' });
    const full = await built.app.inject({ method: 'GET', headers: built.auth, url });
    expect(full.statusCode).toBe(200);
  });

  it('rejects a sha that is not a content hash before touching anything', async () => {
    const link = new FakeBlobHost(() => ({ ok: true, data: 'AA==' }));
    const built = await boot(link);
    for (const bad of ['../../etc/passwd', 'zz', 'A'.repeat(64), `${SHA}x`]) {
      const res = await built.app.inject({
        method: 'GET',
        headers: built.auth,
        url: `/api/chats/c1/blob/${encodeURIComponent(bad)}`,
      });
      expect(res.statusCode).toBe(400);
    }
    expect(link.asked).toHaveLength(0);
  });

  it('404s a chat this account does not have, without asking any host', async () => {
    const link = new FakeBlobHost(() => ({ ok: true, data: 'AA==' }));
    const built = await boot(link, { withChat: false });
    const res = await built.app.inject({
      method: 'GET',
      headers: built.auth,
      url: `/api/chats/c1/blob/${SHA}`,
    });
    expect(res.statusCode).toBe(404);
    expect(link.asked).toHaveLength(0);
  });

  it('keeps the host’s own refusal: a missing blob is a 404, never an empty body', async () => {
    const link = new FakeBlobHost(() => ({
      ok: false,
      error: { code: 'not_found' as const, message: 'no blob on this host' },
    }));
    const built = await boot(link);
    const res = await built.app.inject({
      method: 'GET',
      headers: built.auth,
      url: `/api/chats/c1/blob/${SHA}`,
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: 'not_found' });
  });

  it('maps too_large to 413 and an internal failure to 502', async () => {
    for (const [code, status] of [
      ['too_large', 413],
      ['internal', 502],
    ] as const) {
      const link = new FakeBlobHost(() => ({ ok: false, error: { code, message: code } }));
      const built = await boot(link);
      const res = await built.app.inject({
        method: 'GET',
        headers: built.auth,
        url: `/api/chats/c1/blob/${SHA}`,
      });
      expect(res.statusCode).toBe(status);
    }
  });

  it('refuses an offline host up front rather than waiting for a timeout', async () => {
    const link = new FakeBlobHost(() => ({ ok: true, data: 'AA==' }));
    const built = await boot(link);
    link.setStatus('offline');
    link.reachable = false;
    const res = await built.app.inject({
      method: 'GET',
      headers: built.auth,
      url: `/api/chats/c1/blob/${SHA}`,
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ error: 'host_offline' });
    expect(link.asked).toHaveLength(0);
  });

  it('a host that never answers is a 504, not a hung request', async () => {
    const link = new FakeBlobHost(() => null);
    const built = await boot(link);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = built.app.inject({
      method: 'GET',
      headers: built.auth,
      url: `/api/chats/c1/blob/${SHA}`,
    });
    await untilAsked(link);
    await vi.advanceTimersByTimeAsync(BLOB_TIMEOUT_MS + 1);
    const res = await pending;
    expect(res.statusCode).toBe(504);
    expect(res.json()).toMatchObject({ error: 'daemon_timeout' });
  });

  it('ignores an answer from a host that was not asked', async () => {
    const link = new FakeBlobHost(() => ({ ok: true, data: 'AA==' }), 'someone-else');
    const built = await boot(link);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = built.app.inject({
      method: 'GET',
      headers: built.auth,
      url: `/api/chats/c1/blob/${SHA}`,
    });
    await untilAsked(link);
    await vi.advanceTimersByTimeAsync(BLOB_TIMEOUT_MS + 1);
    const res = await pending;
    expect(res.statusCode).toBe(504);
  });

  it('serves a big result the server kept itself, with the host offline and never asked', async () => {
    const link = new FakeBlobHost(() => null);
    const built = await boot(link);
    try {
      const body = [{ type: 'text', text: 'y'.repeat(70_000) }];
      await link.emit({
        type: 'chat.tool_result',
        chatId: 'c1',
        callId: 'k1',
        tool: 'Bash',
        result: body,
        seq: 1,
      } as WireEvent);
      const [held] = await vi.waitFor(async () => {
        const { entries } = await built.store.records.page('c1', { limit: 5 });
        expect(entries).toHaveLength(1);
        return entries as unknown as Array<{ result: { $blob: string } }>;
      });
      link.setStatus('offline'); // the host goes away
      link.reachable = false;

      const res = await built.app.inject({
        method: 'GET',
        headers: built.auth,
        url: `/api/chats/c1/blob/${held!.result.$blob}`,
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toContain('immutable');
      expect(JSON.parse(res.body)).toEqual(body);
      expect(link.asked).toEqual([]);

      // Another chat naming the same hash gets nothing of the server's.
      await link.emit({ type: 'chat.spawned', hostId: 'd1', chatId: 'c2', folder: '/tmp/chat' });
      await built.chatState.settled();
      const other = await built.app.inject({
        method: 'GET',
        headers: built.auth,
        url: `/api/chats/c2/blob/${held!.result.$blob}`,
      });
      expect(other.statusCode).toBe(503);
    } finally {
      await built.app.close();
    }
  });

  it('still asks the host for a blob the server does not hold', async () => {
    const link = new FakeBlobHost(() => ({
      ok: true,
      data: PAYLOAD.toString('base64'),
      mime: 'text/plain',
    }));
    const built = await boot(link);
    try {
      const res = await built.app.inject({
        method: 'GET',
        headers: built.auth,
        url: `/api/chats/c1/blob/${SHA}`,
      });
      expect(res.statusCode).toBe(200);
      expect(link.asked).toHaveLength(1);
    } finally {
      await built.app.close();
    }
  });
});
