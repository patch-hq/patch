// Host files REST (spec/03 § Files).
//
// The server's half is a gate and a relay: authenticate the surface, refuse a
// host that is not registered or not online, round-trip exactly one
// `patch.host_files.request` to THAT host, and turn its answer (or its
// silence) into an HTTP status. The host half is tested against real files in
// packages/host/test/hostFiles/.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import type { WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { HOST_FILES_TIMEOUT_MS } from '../src/host-files-routes.js';

type Req = Extract<WireEvent, { type: 'patch.host_files.request' }>;
type Res = Extract<WireEvent, { type: 'patch.host_files.response' }>;

/** A host link whose host answers host-files requests with `respond`. */
class FakeHostHost extends InProcessHostLink {
  readonly asked: Array<{ hostId?: string; event: Req }> = [];
  constructor(
    private readonly respond: (event: Req) => Omit<Res, 'type' | 'requestId' | 'hostId'> | null,
    private readonly answerAs?: string,
  ) {
    super();
  }
  override sendTo(hostId: string, surfaceId: string, event: WireEvent): boolean {
    const sent = super.sendTo(hostId, surfaceId, event);
    if (event.type !== 'patch.host_files.request' || !sent) return sent;
    this.asked.push({ hostId, event });
    const r = this.respond(event);
    if (r === null) return sent; // never answers
    const from = this.answerAs ?? hostId;
    this.emit(
      { type: 'patch.host_files.response', requestId: event.requestId, hostId: from, ...r },
      from,
    );
    return sent;
  }
}

describe('host files routes', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-host-files-'));
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  async function boot(link: InProcessHostLink) {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(33));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-phone',
      surfaceKind: 'mobile',
      label: 'phone',
      issuedAt: 1,
    });
    registry.setDaemonKey({ hostId: 'd1', publicKey: user.publicKey, issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-phone',
      surfaceKind: 'mobile',
      label: 'phone',
    });
    const built = await buildAll({ logger: false, registry, hostLink: link });
    const auth = { authorization: `Bearer ${jwt}` };
    return { built, auth, registry };
  }

  it('lists the home directory when no path is given, addressed to the named host', async () => {
    const link = new FakeHostHost(() => ({
      ok: true,
      path: '/home/tom',
      parent: '/home',
      entries: [{ name: '.claude', type: 'dir' }],
    }));
    const { built, auth } = await boot(link);
    try {
      const res = await built.app.inject({
        method: 'GET',
        url: '/api/hosts/d1/files',
        headers: auth,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        path: '/home/tom',
        parent: '/home',
        entries: [{ name: '.claude', type: 'dir' }],
      });
      expect(link.asked).toHaveLength(1);
      expect(link.asked[0]!.hostId).toBe('d1');
      expect(link.asked[0]!.event).toMatchObject({ op: 'list', hostId: 'd1' });
      expect(link.asked[0]!.event.path).toBeUndefined();
    } finally {
      await built.app.close();
    }
  });

  it('lists a named directory', async () => {
    const link = new FakeHostHost((e) => ({ ok: true, path: e.path, parent: '/', entries: [] }));
    const { built, auth } = await boot(link);
    try {
      const res = await built.app.inject({
        method: 'GET',
        url: `/api/hosts/d1/files?path=${encodeURIComponent('/etc')}`,
        headers: auth,
      });
      expect(res.statusCode).toBe(200);
      expect(link.asked[0]!.event).toMatchObject({ op: 'list', path: '/etc' });
    } finally {
      await built.app.close();
    }
  });

  it('relays each other operation to the host with its own fields', async () => {
    const link = new FakeHostHost((e) => ({ ok: true, path: e.path }));
    const { built, auth } = await boot(link);
    try {
      const get = (url: string) => built.app.inject({ method: 'GET', url, headers: auth });
      const post = (url: string, payload: object) =>
        built.app.inject({ method: 'POST', url, headers: auth, payload });
      const q = (p: string) => `?path=${encodeURIComponent(p)}`;
      expect((await get(`/api/hosts/d1/files/head${q('/p/a.md')}`)).statusCode).toBe(200);
      expect((await get(`/api/hosts/d1/files/status${q('/p')}`)).statusCode).toBe(200);
      expect((await get('/api/hosts/d1/files/places')).statusCode).toBe(200);
      expect((await get('/api/hosts/d1/files/recent')).statusCode).toBe(200);
      expect((await post('/api/hosts/d1/files/create', { path: '/p/new.md' })).statusCode).toBe(
        200,
      );
      expect((await post('/api/hosts/d1/files/mkdir', { path: '/p/dir' })).statusCode).toBe(200);
      expect(
        (await post('/api/hosts/d1/files/rename', { path: '/p/a', to: '/p/b' })).statusCode,
      ).toBe(200);
      expect((await post('/api/hosts/d1/files/delete', { path: '/p/b' })).statusCode).toBe(200);
      expect(link.asked.map((a) => a.event)).toMatchObject([
        { op: 'head', path: '/p/a.md' },
        { op: 'status', path: '/p' },
        { op: 'places' },
        { op: 'recent' },
        { op: 'create', path: '/p/new.md' },
        { op: 'mkdir', path: '/p/dir' },
        { op: 'rename', path: '/p/a', to: '/p/b' },
        { op: 'delete', path: '/p/b' },
      ]);
    } finally {
      await built.app.close();
    }
  });

  it('returns the host answer for places and recent without its envelope', async () => {
    const link = new FakeHostHost((e) =>
      e.op === 'places'
        ? { ok: true, home: '/h', places: [{ kind: 'home', label: 'Home', path: '/h' }] }
        : { ok: true, changes: [{ path: '/h/a', chatId: 'c', state: 'done', at: 1 }] },
    );
    const { built, auth } = await boot(link);
    try {
      const places = await built.app.inject({
        method: 'GET',
        url: '/api/hosts/d1/files/places',
        headers: auth,
      });
      expect(places.json()).toEqual({
        home: '/h',
        places: [{ kind: 'home', label: 'Home', path: '/h' }],
      });
      const recent = await built.app.inject({
        method: 'GET',
        url: '/api/hosts/d1/files/recent',
        headers: auth,
      });
      expect(recent.json()).toEqual({
        changes: [{ path: '/h/a', chatId: 'c', state: 'done', at: 1 }],
      });
    } finally {
      await built.app.close();
    }
  });

  it('refuses a missing path or destination before asking the host', async () => {
    const link = new FakeHostHost(() => ({ ok: true }));
    const { built, auth } = await boot(link);
    try {
      for (const [method, url, payload] of [
        ['GET', '/api/hosts/d1/files/content', undefined],
        ['GET', '/api/hosts/d1/files/head', undefined],
        ['POST', '/api/hosts/d1/files/create', {}],
        ['POST', '/api/hosts/d1/files/rename', { path: '/a' }],
      ] as const) {
        const res = await built.app.inject({ method, url, headers: auth, payload });
        expect(res.statusCode, url).toBe(400);
        expect(res.json()).toMatchObject({ error: 'path_invalid' });
      }
      expect(link.asked).toHaveLength(0);
    } finally {
      await built.app.close();
    }
  });

  it('reads a file with its version', async () => {
    const link = new FakeHostHost((e) => ({
      ok: true,
      path: e.path,
      content: '# skill\n',
      size: 8,
      version: 'v1',
    }));
    const { built, auth } = await boot(link);
    try {
      const res = await built.app.inject({
        method: 'GET',
        url: `/api/hosts/d1/files/content?path=${encodeURIComponent('/home/tom/SKILL.md')}`,
        headers: auth,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        path: '/home/tom/SKILL.md',
        content: '# skill\n',
        size: 8,
        version: 'v1',
      });
      expect(link.asked[0]!.event).toMatchObject({ op: 'read', path: '/home/tom/SKILL.md' });
    } finally {
      await built.app.close();
    }
  });

  it("serves an image's bytes with its type and no sniffing, and refuses other types", async () => {
    const bytes = Buffer.from([1, 2, 3, 255]);
    const link = new FakeHostHost((e) => ({
      ok: true,
      path: e.path,
      size: 4,
      version: 'v9',
      dataBase64: bytes.toString('base64'),
    }));
    const { built, auth } = await boot(link);
    try {
      const url = (p: string) => `/api/hosts/d1/files/raw?path=${encodeURIComponent(p)}`;
      const ok = await built.app.inject({ method: 'GET', url: url('/a/pic.PNG'), headers: auth });
      expect(ok.statusCode).toBe(200);
      expect(ok.headers['content-type']).toBe('image/png');
      expect(ok.headers['x-content-type-options']).toBe('nosniff');
      expect(ok.headers.etag).toBe('"v9"');
      expect(Buffer.compare(ok.rawPayload, bytes)).toBe(0);
      const refused = await built.app.inject({
        method: 'GET',
        url: url('/a/run.sh'),
        headers: auth,
      });
      expect(refused.statusCode).toBe(415);
      const none = await built.app.inject({
        method: 'GET',
        url: '/api/hosts/d1/files/raw',
        headers: auth,
      });
      expect(none.statusCode).toBe(400);
    } finally {
      await built.app.close();
    }
  });

  it('saves with the base version it was opened at', async () => {
    const link = new FakeHostHost((e) => ({ ok: true, path: e.path, size: 3, version: 'v2' }));
    const { built, auth } = await boot(link);
    try {
      const res = await built.app.inject({
        method: 'PUT',
        url: '/api/hosts/d1/files/content',
        headers: auth,
        payload: { path: '/home/tom/a.md', content: 'new', baseVersion: 'v1' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ path: '/home/tom/a.md', size: 3, version: 'v2' });
      expect(link.asked[0]!.event).toMatchObject({
        op: 'write',
        path: '/home/tom/a.md',
        content: 'new',
        baseVersion: 'v1',
      });
    } finally {
      await built.app.close();
    }
  });

  it('accepts a save as large as the editor allows (past the server-wide 1 MiB body limit)', async () => {
    const link = new FakeHostHost((e) => ({ ok: true, path: e.path, size: 1, version: 'v2' }));
    const { built, auth } = await boot(link);
    try {
      const content = '"\\'.repeat(512 * 1024); // 1 MiB that JSON-escapes to 2 MiB
      const res = await built.app.inject({
        method: 'PUT',
        url: '/api/hosts/d1/files/content',
        headers: auth,
        payload: { path: '/home/tom/a.md', content, baseVersion: 'v1' },
      });
      expect(res.statusCode).toBe(200);
      expect(link.asked[0]!.event.content).toBe(content);
    } finally {
      await built.app.close();
    }
  });

  it('maps each host refusal to its own status', async () => {
    const cases: Array<[NonNullable<Res['error']>['code'], number]> = [
      ['conflict', 409],
      ['exists', 409],
      ['not_empty', 409],
      ['not_found', 404],
      ['path_invalid', 400],
      ['not_a_file', 400],
      ['not_a_directory', 400],
      ['too_large', 413],
      ['binary', 415],
      ['permission_denied', 403],
      ['internal', 502],
    ];
    let answering: NonNullable<Res['error']>['code'] = 'internal';
    const link = new FakeHostHost(() => ({
      ok: false,
      error: { code: answering, message: `m-${answering}` },
    }));
    const { built, auth } = await boot(link);
    try {
      for (const [code, status] of cases) {
        answering = code;
        const res = await built.app.inject({
          method: 'PUT',
          url: '/api/hosts/d1/files/content',
          headers: auth,
          payload: { path: '/x', content: 'y', baseVersion: 'v' },
        });
        expect(res.statusCode, code).toBe(status);
        expect(res.json()).toEqual({ error: code, message: `m-${code}` });
      }
    } finally {
      await built.app.close();
    }
  });

  it('requires a surface credential — before it says anything about the body', async () => {
    const link = new FakeHostHost(() => ({ ok: true }));
    const { built } = await boot(link);
    try {
      for (const [method, url] of [
        ['GET', '/api/hosts/d1/files'],
        ['GET', '/api/hosts/d1/files/content?path=/x'],
        ['PUT', '/api/hosts/d1/files/content'],
        ['POST', '/api/hosts/d1/files/delete'],
        ['GET', '/api/hosts/d1/files/places'],
      ] as const) {
        const res = await built.app.inject({
          method,
          url,
          payload: method === 'GET' ? undefined : {},
        });
        expect(res.statusCode, url).toBe(401);
      }
      expect(link.asked).toHaveLength(0);
    } finally {
      await built.app.close();
    }
  });

  it('refuses an unregistered host by name, never falling through to the attached one', async () => {
    const link = new FakeHostHost(() => ({ ok: true, entries: [] }));
    const { built, auth } = await boot(link);
    try {
      const res = await built.app.inject({
        method: 'GET',
        url: '/api/hosts/stranger/files',
        headers: auth,
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ error: 'unknown_host', hostId: 'stranger' });
      expect(link.asked).toHaveLength(0);
    } finally {
      await built.app.close();
    }
  });

  it('refuses an offline host up front rather than waiting out a timeout', async () => {
    const link = new FakeHostHost(() => ({ ok: true, entries: [] }));
    link.setStatus('offline');
    link.reachable = false;
    const { built, auth } = await boot(link);
    try {
      const res = await built.app.inject({
        method: 'GET',
        url: '/api/hosts/d1/files',
        headers: auth,
      });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toMatchObject({ error: 'host_offline', hostId: 'd1' });
      expect(link.asked).toHaveLength(0);
    } finally {
      await built.app.close();
    }
  });

  it('rejects a malformed body or a missing path as 400 without asking the host', async () => {
    const link = new FakeHostHost(() => ({ ok: true }));
    const { built, auth } = await boot(link);
    try {
      for (const payload of [
        { path: '/x', content: 'y' },
        { path: '/x', baseVersion: 'v' },
        { content: 'y', baseVersion: 'v' },
        { path: '', content: 'y', baseVersion: 'v' },
        { path: '/x', content: 1, baseVersion: 'v' },
      ]) {
        const res = await built.app.inject({
          method: 'PUT',
          url: '/api/hosts/d1/files/content',
          headers: auth,
          payload,
        });
        expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      }
      const read = await built.app.inject({
        method: 'GET',
        url: '/api/hosts/d1/files/content',
        headers: auth,
      });
      expect(read.statusCode).toBe(400);
      expect(link.asked).toHaveLength(0);
    } finally {
      await built.app.close();
    }
  });

  it('a host that never answers is a 504', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const link = new FakeHostHost(() => null);
    const { built, auth } = await boot(link);
    try {
      const pending = built.app.inject({
        method: 'GET',
        url: '/api/hosts/d1/files',
        headers: auth,
      });
      await vi.waitFor(() => expect(link.asked).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(HOST_FILES_TIMEOUT_MS + 1);
      const res = await pending;
      expect(res.statusCode).toBe(504);
    } finally {
      vi.useRealTimers();
      await built.app.close();
    }
  });

  it('ignores an answer from a host that was not asked', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const link = new FakeHostHost(() => ({ ok: true, entries: [] }), 'd2');
    const { built, auth } = await boot(link);
    try {
      const pending = built.app.inject({
        method: 'GET',
        url: '/api/hosts/d1/files',
        headers: auth,
      });
      await vi.waitFor(() => expect(link.asked).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(HOST_FILES_TIMEOUT_MS + 1);
      expect((await pending).statusCode).toBe(504);
    } finally {
      vi.useRealTimers();
      await built.app.close();
    }
  });

  it('never relays a host-files response to connected surfaces', async () => {
    const link = new InProcessHostLink();
    const { built } = await boot(link);
    try {
      const sent: string[] = [];
      built.wsHub.onBroadcast((event) => sent.push(JSON.stringify(event)));
      await link.emit({
        type: 'patch.host_files.response',
        requestId: 'orphan',
        hostId: 'd1',
        ok: true,
        content: 'secret',
      });
      expect(sent.filter((d) => d.includes('patch.host_files.response'))).toEqual([]);
    } finally {
      await built.app.close();
    }
  });
});
