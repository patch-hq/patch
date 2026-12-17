// Read aloud: POST /api/chats/:chatId/tts asks the host that owns the chat to
// speak the text and returns its WAV clip, or the right refusal.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import type { WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

type Req = Extract<WireEvent, { type: 'patch.tts.request' }>;
type Res = Extract<WireEvent, { type: 'patch.tts.response' }>;

const CLIP = Buffer.from('RIFFfakewavbytes');

class FakeTtsHost extends InProcessHostLink {
  readonly asked: Req[] = [];
  constructor(private readonly respond: (e: Req) => Omit<Res, 'type' | 'requestId' | 'hostId'>) {
    super();
  }
  override sendTo(hostId: string, surfaceId: string, event: WireEvent): void {
    super.sendTo(hostId, surfaceId, event);
    if (event.type !== 'patch.tts.request') return;
    this.asked.push(event);
    this.emit(
      { type: 'patch.tts.response', requestId: event.requestId, hostId, ...this.respond(event) },
      hostId,
    );
  }
}

describe('tts routes', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-tts-routes-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function boot(link: InProcessHostLink) {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(34));
    const registry = Registry.load(mkdtempSync(join(dir, 'reg-')));
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-t',
      surfaceKind: 'terminal',
      label: 'cli',
      issuedAt: 1,
    });
    registry.setDaemonKey({ hostId: 'd1', publicKey: user.publicKey, issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-t',
      surfaceKind: 'terminal',
      label: 'cli',
    });
    const built = await buildAll({ logger: false, registry, hostLink: link });
    await link.emit({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/tmp/chat' });
    return { built, headers: { authorization: `Bearer ${jwt}` } };
  }

  it('returns the host clip as audio/wav, asked of the chat’s own host', async () => {
    const link = new FakeTtsHost(() => ({
      ok: true,
      mime: 'audio/wav',
      data: CLIP.toString('base64'),
    }));
    const { built, headers } = await boot(link);
    const res = await built.app.inject({
      method: 'POST',
      url: '/api/chats/c1/tts',
      headers,
      payload: { text: 'hello there' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('audio/wav');
    expect(res.rawPayload.equals(CLIP)).toBe(true);
    expect(link.asked).toHaveLength(1);
    expect(link.asked[0]).toMatchObject({ hostId: 'd1', text: 'hello there' });
  });

  it('needs a credential', async () => {
    const link = new FakeTtsHost(() => ({ ok: true, data: 'AA==' }));
    const { built } = await boot(link);
    const res = await built.app.inject({
      method: 'POST',
      url: '/api/chats/c1/tts',
      payload: { text: 'hi' },
    });
    expect(res.statusCode).toBe(401);
    expect(link.asked).toHaveLength(0);
  });

  it('refuses empty text and an unknown chat', async () => {
    const link = new FakeTtsHost(() => ({ ok: true, data: 'AA==' }));
    const { built, headers } = await boot(link);
    const empty = await built.app.inject({
      method: 'POST',
      url: '/api/chats/c1/tts',
      headers,
      payload: { text: ' ' },
    });
    expect(empty.statusCode).toBe(400);
    const missing = await built.app.inject({
      method: 'POST',
      url: '/api/chats/nope/tts',
      headers,
      payload: { text: 'hi' },
    });
    expect(missing.statusCode).toBe(404);
  });

  it('an engine that is not ready is a 503 with its words, a failed one a 502', async () => {
    let code: 'unavailable' | 'internal' = 'unavailable';
    const link = new FakeTtsHost(() => ({ ok: false, error: { code, message: `engine ${code}` } }));
    const { built, headers } = await boot(link);
    const a = await built.app.inject({
      method: 'POST',
      url: '/api/chats/c1/tts',
      headers,
      payload: { text: 'hi' },
    });
    expect(a.statusCode).toBe(503);
    expect(a.json().message).toBe('engine unavailable');
    code = 'internal';
    const b = await built.app.inject({
      method: 'POST',
      url: '/api/chats/c1/tts',
      headers,
      payload: { text: 'hi' },
    });
    expect(b.statusCode).toBe(502);
  });
});
