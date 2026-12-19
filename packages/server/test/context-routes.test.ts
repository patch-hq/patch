// What a chat's agent was handed: the manifest in force at a turn, and the text behind one item,
// relayed from the host that owns the chat (BUILD-PLAN § 2).

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import type { ContextManifest, WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

type Req = Extract<WireEvent, { type: 'patch.blob.request' }>;

const SHA = 'b'.repeat(64);
const OTHER = 'c'.repeat(64);
const FILE = Buffer.from('# CLAUDE.md\nbe kind');

class FakeContextHost extends InProcessHostLink {
  readonly asked: Req[] = [];
  override sendTo(hostId: string, surfaceId: string, event: WireEvent): boolean {
    const sent = super.sendTo(hostId, surfaceId, event);
    if (event.type !== 'patch.blob.request') return sent;
    this.asked.push(event);
    this.emit(
      {
        type: 'patch.blob.response',
        requestId: event.requestId,
        hostId,
        ok: true,
        mime: 'text/markdown',
        data: FILE.toString('base64'),
      },
      hostId,
    );
    return sent;
  }
}

const manifest = (capturedAt: number, hash?: string): ContextManifest => ({
  provider: 'claude',
  capturedAt,
  items: [
    {
      id: 'p',
      kind: 'patch_prompt',
      owner: 'patch',
      grade: 'exact',
      label: 'Tools',
      source: 'x',
      promptId: 'agent.tools-guidance',
    },
    ...(hash
      ? [
          {
            id: 'f',
            kind: 'file' as const,
            owner: 'user' as const,
            grade: 'listed' as const,
            label: 'CLAUDE.md',
            source: '/p/CLAUDE.md',
            hash,
          },
        ]
      : []),
  ],
});

describe('context routes', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-context-routes-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  async function boot() {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(34));
    const registry = Registry.load(mkdtempSync(join(dir, 'reg-')));
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-web', surfaceKind: 'web', label: 'web', issuedAt: 1 });
    registry.setDaemonKey({ hostId: 'd1', publicKey: user.publicKey, issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-web',
      surfaceKind: 'web',
      label: 'web',
    });
    const link = new FakeContextHost();
    const built = await buildAll({ logger: false, registry, hostLink: link });
    await link.emit({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/tmp/chat' });
    const capture = async (seq: number, m: ContextManifest) =>
      await link.emit({
        type: 'chat.context',
        chatId: 'c1',
        seq,
        hash: `h${seq}`,
        manifest: m,
      } as WireEvent);
    return { built, link, capture, auth: { authorization: `Bearer ${jwt}` } };
  }

  it('answers null for a chat with no capture, never an empty manifest', async () => {
    const { built, auth } = await boot();
    const res = await built.app.inject({
      method: 'GET',
      url: '/api/chats/c1/context',
      headers: auth,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ chatId: 'c1', context: null, captures: [], judgeRulings: [] });
  });

  it('answers the capture in force at a turn, and lists them all', async () => {
    const { built, capture, auth } = await boot();
    await capture(2, manifest(100));
    await capture(9, manifest(200, SHA));
    const get = (q = '') =>
      built.app.inject({ method: 'GET', url: `/api/chats/c1/context${q}`, headers: auth });

    expect((await get()).json()).toMatchObject({
      context: { seq: 9, hash: 'h9' },
      captures: [
        { seq: 2, hash: 'h2', capturedAt: 100 },
        { seq: 9, hash: 'h9', capturedAt: 200 },
      ],
    });
    expect((await get('?atSeq=5')).json().context).toMatchObject({ seq: 2, hash: 'h2' });
    expect((await get('?atSeq=1')).json().context).toBeNull();
    expect((await get('?atSeq=x')).statusCode).toBe(400);
  });

  it('lists the goal judge rulings, and relays the text a ruling names', async () => {
    const { built, link, auth } = await boot();
    await link.emit({
      type: 'chat.judge_ruling',
      chatId: 'c1',
      seq: 6,
      rulingId: 'r1',
      at: 5,
      model: 'm',
      strictness: 'review',
      promptHash: SHA,
      promptBytes: 3,
      tools: ['Read'],
      history: { chatId: 'c1', throughSeq: 5 },
    } as WireEvent);
    const list = await built.app.inject({
      method: 'GET',
      url: '/api/chats/c1/context',
      headers: auth,
    });
    expect(list.json().judgeRulings).toEqual([
      expect.objectContaining({ seq: 6, rulingId: 'r1', promptHash: SHA, tools: ['Read'] }),
    ]);
    const blob = await built.app.inject({
      method: 'GET',
      url: `/api/chats/c1/context/blob/${SHA}`,
      headers: auth,
    });
    expect(blob.statusCode).toBe(200);
  });

  it('needs a credential and a chat the account has', async () => {
    const { built, auth } = await boot();
    expect(
      (await built.app.inject({ method: 'GET', url: '/api/chats/c1/context' })).statusCode,
    ).toBe(401);
    expect(
      (await built.app.inject({ method: 'GET', url: `/api/chats/c1/context/blob/${SHA}` }))
        .statusCode,
    ).toBe(401);
    expect(
      (await built.app.inject({ method: 'GET', url: '/api/chats/nope/context', headers: auth }))
        .statusCode,
    ).toBe(404);
  });

  it('relays the text of a file a capture names, asking the owning host with the context kind', async () => {
    const { built, link, capture, auth } = await boot();
    await capture(3, manifest(100, SHA));
    const res = await built.app.inject({
      method: 'GET',
      url: `/api/chats/c1/context/blob/${SHA}`,
      headers: auth,
    });
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(FILE)).toBe(true);
    expect(res.headers['content-type']).toBe('text/markdown');
    expect(res.headers['cache-control']).toContain('private');
    expect(link.asked).toHaveLength(1);
    expect(link.asked[0]).toMatchObject({ chatId: 'c1', hostId: 'd1', sha: SHA, kind: 'context' });
  });

  it('refuses a hash no capture of the chat names, without asking the host', async () => {
    const { built, link, capture, auth } = await boot();
    await capture(3, manifest(100, SHA));
    const res = await built.app.inject({
      method: 'GET',
      url: `/api/chats/c1/context/blob/${OTHER}`,
      headers: auth,
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe('not_in_context');
    expect(link.asked).toHaveLength(0);
    const bad = await built.app.inject({
      method: 'GET',
      url: '/api/chats/c1/context/blob/zz',
      headers: auth,
    });
    expect(bad.statusCode).toBe(400);
  });

  it('says so when the owning host is offline', async () => {
    const { built, link, capture, auth } = await boot();
    await capture(3, manifest(100, SHA));
    link.setStatus('offline');
    const res = await built.app.inject({
      method: 'GET',
      url: `/api/chats/c1/context/blob/${SHA}`,
      headers: auth,
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ error: 'host_offline', hostId: 'd1' });
  });
});
