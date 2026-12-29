// Pads — the real round trip (spec/14 § Pads): an agent's patch.pad.request
// creates a Pad over the host link → the editor and the design's files are
// served from the signed URL → the user's changes land in the shared store → Send
// draws a real picture of each change in a real browser and delivers the batch
// into the owning chat as a `chat.input` → the agent's reply closes it.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { WireTestClient } from '@patch/wire/test-client';
import type { WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { padWriteUrl } from './helpers/pad-write-url.js';

const PAGE = `<!doctype html><html><head><title>Home</title></head><body style="margin:0">
<h1 id="t" style="margin:40px">Credit</h1><button id="b" style="margin:40px">Go</button></body></html>`;
const b64 = (s: string): string => Buffer.from(s).toString('base64');
const SEL = { selector: 'html > body > h1:nth-of-type(1)', label: 'h1 "Credit"' };

type Res = Extract<WireEvent, { type: 'patch.pad.response' }>;
let n = 0;

const sendUrl = (pad: { frameUrl: string }): string =>
  `/api/pads/${pad.frameUrl.split('/')[3]}/send`;

describe('pads', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-pads-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  async function makeApp() {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(7));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const hostLink = new InProcessHostLink();
    const built = await buildAll({ logger: false, registry, hostLink });
    // Pictures and thumbnails are drawn by a browser that loads the Pad from the server itself.
    await built.app.listen({ port: 0, host: '127.0.0.1' });
    await hostLink.emit({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/tmp/chat' });
    await hostLink.emit({ type: 'chat.spawned', hostId: 'd1', chatId: 'c2', folder: '/tmp/chat2' });
    registry.upsertSurface({
      surfaceId: 'srf-test',
      surfaceKind: 'web',
      label: 'test',
      issuedAt: 1,
    });
    const bearer = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-test',
      surfaceKind: 'web',
      label: 'test',
    });
    const auth = { authorization: `Bearer ${bearer}` };
    const ask = async (chatId: string, req: Record<string, unknown>): Promise<Res> => {
      const requestId = `r${++n}`;
      await hostLink.emit({ type: 'patch.pad.request', requestId, chatId, ...req } as WireEvent);
      // A collect draws each change in Chromium, which takes seconds on a loaded machine.
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        const hit = hostLink.sent.find(
          (s) => s.event.type === 'patch.pad.response' && s.event.requestId === requestId,
        );
        if (hit) {
          expect(hit.hostId).toBe('d1'); // the reply goes back to the asking host
          return hit.event as Res;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error('no patch.pad.response');
    };
    const create = async (chatId = 'c1') => {
      const res = await ask(chatId, {
        op: 'create',
        name: 'Care screens',
        app: 'Dog Log',
        device: 'phone',
        files: [
          { path: 'index.html', base64: b64(PAGE) },
          { path: 'other.html', base64: b64(PAGE.replace('Home', 'Other')) },
        ],
      });
      expect(res.ok, JSON.stringify(res.error)).toBe(true);
      const pad = res.result as { id: string; screens: { id: string; name: string }[] };
      return { ...pad, frameUrl: await padWriteUrl(built.app, bearer, pad.id) };
    };
    return { built, hostLink, registry, user, bearer, auth, ask, create };
  }

  it('an agent creates a Pad; the editor, files and API are served from its signed URL', async () => {
    const { built, create } = await makeApp();
    try {
      const pad = await create();
      expect(pad.screens.map((s) => s.name)).toEqual(['Home', 'Other']);
      const editor = await built.app.inject({ method: 'GET', url: pad.frameUrl });
      expect(editor.statusCode).toBe(200);
      expect(editor.body).toContain('id="frame"');
      const js = await built.app.inject({ method: 'GET', url: `${pad.frameUrl}editor.js` });
      expect(js.statusCode).toBe(200);
      expect(js.body).toContain('pad-tooltip');
      const file = await built.app.inject({ method: 'GET', url: `${pad.frameUrl}f/index.html` });
      expect(file.body).toContain('Credit');
      const state = await built.app.inject({ method: 'GET', url: `${pad.frameUrl}api` });
      expect(state.json()).toMatchObject({
        design: { id: pad.id, name: 'Care screens' },
        changes: [],
        device: 'phone',
      });
      // A wrong signature, and a path outside the pad, are refused.
      const bad = await built.app.inject({
        method: 'GET',
        url: pad.frameUrl.replace(/.\/$/, (m) => (m[0] === 'A' ? 'E/' : 'A/')),
      });
      expect(bad.statusCode).toBe(401);
      const esc = await built.app.inject({
        method: 'GET',
        url: `${pad.frameUrl}f/..%2f..%2fpad.json`,
      });
      expect(esc.statusCode).toBeGreaterThanOrEqual(400);
    } finally {
      await built.app.close();
    }
  });

  it("every Pad an agent is told of can be read but not written; a person's app is given the editor", async () => {
    const { built, registry, user, bearer, ask } = await makeApp();
    try {
      vi.stubEnv('PATCH_PUBLIC_URL', 'https://patch.test/');
      const files = [{ path: 'index.html', base64: b64(PAGE) }];
      const change = { screen: 'index', kind: 'delete', target: SEL };
      const post = (frameUrl: string) =>
        built.app.inject({ method: 'POST', url: `${frameUrl}api/changes`, payload: change });
      const told = async (req: Record<string, unknown>) => {
        const res = await ask('c1', req);
        expect(res.ok, JSON.stringify(res.error)).toBe(true);
        return res.result as { id: string; frameUrl: string; pads: { frameUrl: string }[] };
      };
      const readsOnly = async (op: string, frameUrl: string) => {
        const read = await built.app.inject({ method: 'GET', url: `${frameUrl}api` });
        expect(read.statusCode, op).toBe(200);
        expect(read.json(), op).not.toHaveProperty('changes');
        const written = await post(frameUrl);
        expect(written.statusCode, op).toBe(403);
        expect(written.json(), op).toEqual({ error: 'link_read_only' });
      };

      const created = await told({ op: 'create', name: 'Links', files });
      const padId = created.id;
      await readsOnly('create', created.frameUrl);
      await readsOnly('update', (await told({ op: 'update', padId, files })).frameUrl);
      await readsOnly('list', (await told({ op: 'list' })).pads[0]!.frameUrl);
      await readsOnly('collect, nothing pending', (await told({ op: 'collect', padId })).frameUrl);

      // The surface's address writes, which also gives collect and reply a batch.
      const surface = await padWriteUrl(built.app, bearer, padId);
      expect((await post(surface)).statusCode).toBe(200);
      await readsOnly('collect', (await told({ op: 'collect', padId })).frameUrl);
      await readsOnly('reply', (await told({ op: 'reply', padId, text: 'Done' })).frameUrl);

      // A terminal's credential is a file an agent can read, so it is told what an agent is.
      const terminal = { surfaceId: 'srf-cli', surfaceKind: 'terminal', label: 'cli' } as const;
      registry.upsertSurface({ ...terminal, issuedAt: 1 });
      const cli = await mintSurfaceCredential({ userPrivateKey: user.privateKey, ...terminal });
      const headers = { authorization: `Bearer ${cli}` };
      const get = (url: string) => built.app.inject({ method: 'GET', url, headers });
      await readsOnly('GET pads', (await get('/api/pads')).json().pads[0].frameUrl);
      await readsOnly('GET pad', (await get(`/api/pads/${padId}`)).json().frameUrl);
      const renamed = await built.app.inject({
        method: 'PATCH',
        url: `/api/pads/${padId}`,
        headers,
        payload: { name: 'Links' },
      });
      await readsOnly('PATCH pad', renamed.json().frameUrl);
    } finally {
      vi.unstubAllEnvs();
      await built.app.close();
    }
  }, 60_000);

  it('has no size cap: a Pad over the old 40 MB limit is created', async () => {
    const { built, ask } = await makeApp();
    try {
      const filler = Buffer.alloc(41 * 1024 * 1024, 1).toString('base64');
      const res = await ask('c1', {
        op: 'create',
        name: 'Big review',
        app: 'Dog Log',
        device: 'phone',
        files: [
          { path: 'index.html', base64: b64(PAGE) },
          { path: 'big.bin', base64: filler },
        ],
      });
      expect(res.ok, JSON.stringify(res.error)).toBe(true);
    } finally {
      await built.app.close();
    }
  });

  it('flags a Patch Pad that carries no real-app reference', async () => {
    const { built, ask } = await makeApp();
    try {
      const make = async (app: string, extra: string[]) => {
        const res = await ask('c1', {
          op: 'create',
          name: 'Host offline',
          app,
          files: [
            { path: 'index.html', base64: b64(PAGE) },
            ...extra.map((path) => ({ path, base64: b64('x') })),
          ],
        });
        expect(res.ok, JSON.stringify(res.error)).toBe(true);
        return res.result as { warnings?: string[] };
      };
      expect((await make('Patch', [])).warnings?.[0]).toMatch(/No real-Patch reference/);
      expect((await make('Patch', ['real.css'])).warnings).toBeUndefined();
      expect((await make('patch', ['reference/chat.png'])).warnings).toBeUndefined();
      expect((await make('Dog Log', [])).warnings).toBeUndefined();
    } finally {
      await built.app.close();
    }
  });

  it('refuses a link that is not one, an edited one and one for another Pad, and says why to a browser', async () => {
    const { built, create } = await makeApp();
    try {
      const pad = await create();
      const [, id, link] = /^\/api\/padx\/([^/]+)\/([^/]+)\/$/.exec(pad.frameUrl)!;
      const get = (token: string, accept?: string) =>
        built.app.inject({
          method: 'GET',
          url: `/api/padx/${id}/${token}/`,
          headers: accept ? { accept } : {},
        });
      // The form of link Pads had before: a 64-character signature.
      expect((await get('0'.repeat(64))).json()).toEqual({ error: 'unauthenticated' });
      expect((await get(encodeURIComponent('é'.repeat(43)))).statusCode).toBe(401);
      expect((await get(link!.replace(/^w/, 'r'))).statusCode).toBe(401);
      const page = await get('0'.repeat(64), 'text/html');
      expect(page.statusCode).toBe(401);
      expect(page.body).toContain('This Pad link does not work. Open the Pad in Patch.');
      const other = await built.app.inject({ method: 'GET', url: `/api/padx/nope/${link}/` });
      expect(other.statusCode).toBe(401);

      const realNow = Date.now;
      Date.now = () => realNow() + 25 * 3600 * 1000;
      try {
        expect((await get(link!)).json()).toEqual({ error: 'link_expired' });
        expect((await get(link!, 'text/html')).body).toContain('This link has expired.');
      } finally {
        Date.now = realNow;
      }
    } finally {
      await built.app.close();
    }
  });

  it('serves a pad file whose name holds a percent sign', async () => {
    const { built, ask } = await makeApp();
    try {
      const res = await ask('c1', {
        op: 'create',
        name: 'Odd names',
        app: 'Dog Log',
        device: 'phone',
        files: [
          { path: 'index.html', base64: b64(PAGE) },
          { path: 'pic%.txt', base64: b64('hello') },
        ],
      });
      expect(res.ok, JSON.stringify(res.error)).toBe(true);
      const { frameUrl } = res.result as { frameUrl: string };
      const file = await built.app.inject({ method: 'GET', url: `${frameUrl}f/pic%25.txt` });
      expect(file.statusCode).toBe(200);
      expect(file.body).toBe('hello');
    } finally {
      await built.app.close();
    }
  });

  it('a Pad can take two library screens that share a name, as captures can', async () => {
    const { built, auth } = await makeApp();
    try {
      const src = (
        await built.app.inject({
          method: 'POST',
          url: '/api/pads',
          headers: auth,
          payload: {
            name: 'Source',
            app: 'Patch',
            chatId: 'c1',
            screens: [
              { name: 'Chat', html: `${PAGE}<a href="/pads/p/w.abc.1.${'x'.repeat(43)}/">x</a>` },
            ],
          },
        })
      ).json();
      const kept = readFileSync(join(dir, 'pads', src.id, 'files', 'cap-chat.html'), 'utf8');
      expect(kept).toBe(`${PAGE}<a href="/pads/p//">x</a>`);
      const from = await built.app.inject({
        method: 'POST',
        url: '/api/pads',
        headers: auth,
        payload: {
          name: 'Twice',
          app: 'Patch',
          chatId: 'c1',
          from: [
            { padId: src.id, screenId: 'chat' },
            { padId: src.id, screenId: 'chat' },
          ],
        },
      });
      expect(from.statusCode, from.body).toBe(200);
      const ids = from.json().screens.map((s: { id: string }) => s.id);
      expect(ids).toHaveLength(2);
      expect(new Set(ids).size).toBe(2);
    } finally {
      await built.app.close();
    }
  });

  it('a resize keeps the text size it scaled to', async () => {
    const { built, create } = await makeApp();
    try {
      const pad = await create();
      const r = await built.app.inject({
        method: 'POST',
        url: `${pad.frameUrl}api/changes`,
        payload: {
          screen: 'index',
          kind: 'resize',
          target: SEL,
          fromWidth: 100,
          fromHeight: 20,
          width: 200,
          height: 40,
          fontSize: 32,
        },
      });
      expect(r.statusCode).toBe(200);
      expect(JSON.stringify(r.json())).toContain('"fontSize":32');
    } finally {
      await built.app.close();
    }
  });

  it('changes are shared and fold; Send draws pictures and delivers into the owning chat; the reply closes the batch', async () => {
    const { built, auth, hostLink, create, ask } = await makeApp();
    try {
      const pad = await create();
      const api = `${pad.frameUrl}api`;
      const post = (url: string, payload: unknown) =>
        built.app.inject({ method: 'POST', url, payload: payload as object });
      expect(
        (await post(`${api}/changes`, { screen: 'index', kind: 'move', target: SEL, dx: 5, dy: 0 }))
          .statusCode,
      ).toBe(200);
      const moved = await post(`${api}/changes`, {
        screen: 'index',
        kind: 'move',
        target: SEL,
        dx: 30,
        dy: 12,
      });
      const note = await post(`${api}/changes`, {
        screen: 'other',
        kind: 'note',
        target: SEL,
        text: 'Make it bigger',
        offset: { x: 10, y: 10 },
      });
      expect(note.statusCode).toBe(200);
      const unknown = await post(`${api}/changes`, { screen: 'nope', kind: 'delete', target: SEL });
      expect(unknown.statusCode).toBe(400);
      let state = (await built.app.inject({ method: 'GET', url: api })).json();
      expect(state.changes).toHaveLength(2); // the two moves folded
      expect(moved.json()).toMatchObject({ dx: 30, dy: 12 });

      const sent = await built.app.inject({
        method: 'POST',
        url: sendUrl(pad),
        headers: { ...auth, host: 'patch.test', 'x-forwarded-proto': 'https' },
      });
      expect(sent.statusCode, sent.body).toBe(200);
      const input = hostLink.sent.find((s) => s.event.type === 'chat.input')!.event as Extract<
        WireEvent,
        { type: 'chat.input' }
      >;
      expect(input.chatId).toBe('c1');
      expect(input.source).toEqual({
        kind: 'pad',
        padId: expect.any(String),
        name: 'Care screens',
      });
      expect(input.message).toContain('[Pad] The user sent 2 changes on "Care screens"');
      expect(input.message).toContain('Moved h1 "Credit" 30px right, 12px down');
      expect(input.message).toContain('Note on h1 "Credit": "Make it bigger"');
      const pic = /picture: https:\/\/patch\.test(\S+\.png)/.exec(input.message);
      expect(pic).not.toBeNull();
      const png = await built.app.inject({ method: 'GET', url: pic![1]! });
      expect(png.statusCode).toBe(200);
      expect(png.headers['content-type']).toBe('image/png');
      expect(png.rawPayload.subarray(1, 4).toString()).toBe('PNG');

      state = (await built.app.inject({ method: 'GET', url: api })).json();
      expect(state.changes.every((c: { status: string }) => c.status === 'sent')).toBe(true);
      const listed = await ask('c1', { op: 'list' });
      expect((listed.result as { pads: { working: boolean }[] }).pads[0]!.working).toBe(true);

      const replied = await ask('c1', {
        op: 'reply',
        padId: pad.id,
        text: 'Moved it and enlarged',
      });
      expect(replied.ok).toBe(true);
      state = (await built.app.inject({ method: 'GET', url: api })).json();
      expect(state.batches[0]).toMatchObject({ status: 'done', reply: 'Moved it and enlarged' });
      expect(state.changes.every((c: { status: string }) => c.status === 'done')).toBe(true);
    } finally {
      await built.app.close();
    }
  }, 60_000);

  it('an editor still sending by its link is told to update Patch', async () => {
    const { built, create } = await makeApp();
    const pad = await create();
    try {
      const res = await built.app.inject({ method: 'POST', url: `${pad.frameUrl}api/send` });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'Update Patch to send' });
    } finally {
      await built.app.close();
    }
  });

  it('Send with nothing pending is refused, and a second Send while one is running is refused', async () => {
    const { built, auth, create } = await makeApp();
    try {
      const pad = await create();
      const api = `${pad.frameUrl}api`;
      const empty = await built.app.inject({ method: 'POST', url: sendUrl(pad), headers: auth });
      expect(empty.statusCode).toBe(400);
      expect(empty.json().error).toMatch(/nothing to send/);
      await built.app.inject({
        method: 'POST',
        url: `${api}/changes`,
        payload: { screen: 'index', kind: 'delete', target: SEL },
      });
      const [a, b] = await Promise.all([
        built.app.inject({ method: 'POST', url: sendUrl(pad), headers: auth }),
        built.app.inject({ method: 'POST', url: sendUrl(pad), headers: auth }),
      ]);
      expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    } finally {
      await built.app.close();
    }
  }, 60_000);

  it('a change, an edit, a delete and a Send the device repeats land once', async () => {
    const { built, auth, hostLink, create } = await makeApp();
    try {
      const pad = await create();
      const api = `${pad.frameUrl}api`;
      const call = (method: 'POST' | 'PATCH' | 'DELETE', path: string, payload?: object) =>
        built.app.inject({ method, url: `${api}${path}`, payload });
      const state = async () =>
        (await built.app.inject({ method: 'GET', url: api })).json() as {
          changes: { id: string; dx?: number; status: string }[];
          batches: { id: string }[];
        };
      const move = (id: string, dx: number) => ({
        id,
        screen: 'index',
        kind: 'move',
        target: SEL,
        dx,
        dy: 0,
      });

      const first = await call('POST', '/changes', move('a1a1a1a1a1a1', 5));
      expect(first.json().id).toBe('a1a1a1a1a1a1');
      await call('POST', '/changes', move('a1a1a1a1a1a1', 5));
      // A second move folds into the first; repeating it neither adds nor moves it again.
      await call('POST', '/changes', move('b2b2b2b2b2b2', 9));
      await call('POST', '/changes', move('b2b2b2b2b2b2', 9));
      expect((await state()).changes).toMatchObject([{ id: 'a1a1a1a1a1a1', dx: 9 }]);
      // The folded id still names the change it was folded into.
      expect((await call('PATCH', '/changes/b2b2b2b2b2b2', { dx: 11 })).json().dx).toBe(11);

      expect((await call('POST', '/changes', { ...move('nothex', 1) })).statusCode).toBe(400);

      expect((await call('DELETE', '/changes/a1a1a1a1a1a1')).statusCode).toBe(200);
      expect((await call('DELETE', '/changes/a1a1a1a1a1a1')).statusCode).toBe(200);
      expect((await state()).changes).toHaveLength(0);

      await call('POST', '/changes', move('c3c3c3c3c3c3', 2));
      const batch = { id: 'd4d4d4d4d4d4' };
      expect(
        (
          await built.app.inject({
            method: 'POST',
            url: sendUrl(pad),
            headers: auth,
            payload: batch,
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await built.app.inject({
            method: 'POST',
            url: sendUrl(pad),
            headers: auth,
            payload: batch,
          })
        ).statusCode,
      ).toBe(200);
      expect((await state()).batches.map((b) => b.id)).toEqual(['d4d4d4d4d4d4']);
      expect(hostLink.sent.filter((s) => s.event.type === 'chat.input')).toHaveLength(1);
      // A change repeated after it was sent is not made again.
      await call('POST', '/changes', move('c3c3c3c3c3c3', 2));
      expect((await state()).changes).toMatchObject([{ id: 'c3c3c3c3c3c3', status: 'sent' }]);
    } finally {
      await built.app.close();
    }
  }, 60_000);

  it('serves one worker for every Pad, and marks the design revision on its state', async () => {
    const { built, create } = await makeApp();
    try {
      const pad = await create();
      const sw = await built.app.inject({ method: 'GET', url: '/api/padx/sw.js' });
      expect(sw.statusCode).toBe(200);
      expect(sw.headers['content-type']).toContain('javascript');
      const state = await built.app.inject({ method: 'GET', url: `${pad.frameUrl}api` });
      expect(state.headers['pad-rev']).toBe(String(state.json().rev));
    } finally {
      await built.app.close();
    }
  });

  it('a Send the host link cannot take is refused and leaves the changes pending', async () => {
    const { built, auth, hostLink, create } = await makeApp();
    try {
      const pad = await create();
      const api = `${pad.frameUrl}api`;
      await built.app.inject({
        method: 'POST',
        url: `${api}/changes`,
        payload: { screen: 'index', kind: 'delete', target: SEL },
      });
      const send = vi.spyOn(hostLink, 'send').mockReturnValue(false);
      const res = await built.app.inject({ method: 'POST', url: sendUrl(pad), headers: auth });
      send.mockRestore();
      expect(res.statusCode).toBe(503);
      const state = await built.app.inject({ method: 'GET', url: api });
      expect(state.json().changes.map((c: { status: string }) => c.status)).toEqual(['pending']);
    } finally {
      await built.app.close();
    }
  }, 60_000);

  it('collect: nothing pending sends nothing; pending changes arrive as a [Pad] message that says the user did not send them', async () => {
    const { built, hostLink, create, ask } = await makeApp();
    try {
      const pad = await create();
      const api = `${pad.frameUrl}api`;
      const inputs = () => hostLink.sent.filter((s) => s.event.type === 'chat.input');

      const empty = await ask('c1', { op: 'collect', padId: pad.id });
      expect(empty.ok, JSON.stringify(empty.error)).toBe(true);
      expect(empty.result).toMatchObject({ id: pad.id, collected: 0 });
      expect((empty.result as { message: string }).message).toMatch(/no pending changes/);
      expect(inputs()).toHaveLength(0);

      await built.app.inject({
        method: 'POST',
        url: `${api}/changes`,
        payload: { screen: 'index', kind: 'delete', target: SEL },
      });
      const foreign = await ask('c2', { op: 'collect', padId: pad.id });
      expect(foreign.ok).toBe(false);
      expect(foreign.error?.message).toMatch(/belongs to another chat/);

      vi.stubEnv('PATCH_PUBLIC_URL', '');
      vi.stubEnv('PATCH_SERVER_URL', '');
      const noUrl = await ask('c1', { op: 'collect', padId: pad.id });
      expect(noUrl.ok).toBe(false);
      expect(noUrl.error?.message).toMatch(/no public URL configured/);
      expect(inputs()).toHaveLength(0);

      vi.stubEnv('PATCH_PUBLIC_URL', 'https://patch.test/');
      const first = await ask('c1', { op: 'collect', padId: pad.id });
      expect(first.ok, JSON.stringify(first.error)).toBe(true);
      expect(first.result).toMatchObject({ collected: 1, pending: 0, working: true });
      expect((first.result as { message: string }).message).not.toMatch(/earlier batch/);
      const input = inputs()[0]!.event as Extract<WireEvent, { type: 'chat.input' }>;
      expect(input.chatId).toBe('c1');
      expect(input.message).toContain('[Pad] You collected 1 change on "Care screens"');
      expect(input.message).toContain('The user has not sent or confirmed these.');
      expect(input.message).not.toContain('The user sent');
      expect(input.message).toContain('Deleted h1 "Credit"');
      const pic = /picture: https:\/\/patch\.test(\/\S+\.png)/.exec(input.message);
      expect(pic).not.toBeNull();
      expect((await built.app.inject({ method: 'GET', url: pic![1]! })).statusCode).toBe(200);

      // A batch still waiting on a reply stays open; the next queues behind it.
      await built.app.inject({
        method: 'POST',
        url: `${api}/changes`,
        payload: { screen: 'other', kind: 'delete', target: SEL },
      });
      const second = await ask('c1', { op: 'collect', padId: pad.id });
      expect(second.ok, JSON.stringify(second.error)).toBe(true);
      expect(second.result).toMatchObject({ collected: 1 });
      expect((second.result as { message: string }).message).toMatch(
        /1 earlier batch was already waiting on a reply/,
      );
      expect(inputs()).toHaveLength(2);
      await ask('c1', { op: 'reply', padId: pad.id, text: 'Removed the heading' });
      const state = (await built.app.inject({ method: 'GET', url: api })).json();
      expect(state.batches.map((b: { status: string }) => b.status)).toEqual(['done', 'sent']);
    } finally {
      vi.unstubAllEnvs();
      await built.app.close();
    }
  }, 60_000);

  it('a message the user types in the chat brings no pending change with it', async () => {
    const { built, hostLink, bearer, create } = await makeApp();
    vi.stubEnv('PATCH_PUBLIC_URL', 'https://patch.test/');
    const { port } = built.app.server.address() as AddressInfo;
    const client = new WireTestClient({ url: `ws://127.0.0.1:${port}/ws`, auth: bearer });
    try {
      const pad = await create();
      const api = `${pad.frameUrl}api`;
      const recorded = await built.app.inject({
        method: 'POST',
        url: `${api}/changes`,
        payload: { screen: 'index', kind: 'delete', target: SEL },
      });
      expect(recorded.statusCode).toBe(200);
      await client.connect();
      client.send({ type: 'chat.input', chatId: 'c1', message: 'hello', localId: 'l1' });
      const told = () =>
        hostLink.sent.flatMap((s) => (s.event.type === 'chat.input' ? [s.event.message] : []));
      await expect.poll(told).toEqual(['hello']);
      // A batch is drawn in a browser before it is sent, so one on its way takes seconds to show.
      await new Promise((r) => setTimeout(r, 6000));
      expect(told()).toEqual(['hello']);
      const state = (await built.app.inject({ method: 'GET', url: api })).json();
      expect(state.changes.map((c: { status: string }) => c.status)).toEqual(['pending']);
    } finally {
      vi.unstubAllEnvs();
      await client.close();
      await built.app.close();
    }
  }, 60_000);

  it('only the owning chat can update or reply; update replaces the files and reports new screens', async () => {
    const { built, ask, create } = await makeApp();
    try {
      const pad = await create();
      const files = [
        { path: 'index.html', base64: b64(PAGE) },
        { path: 'other.html', base64: b64(PAGE) },
        { path: 'third.html', base64: b64(PAGE.replace('Home', 'Third')) },
      ];
      const foreign = await ask('c2', { op: 'update', padId: pad.id, files });
      expect(foreign.ok).toBe(false);
      expect(foreign.error?.message).toMatch(/belongs to another chat/);
      const mine = await ask('c1', { op: 'update', padId: pad.id, files });
      expect(mine.ok).toBe(true);
      expect((mine.result as { addedScreens: string[] }).addedScreens).toEqual(['Third']);
      const missing = await ask('c1', { op: 'update', padId: 'nope', files });
      expect(missing.ok).toBe(false);
      expect(missing.error?.code).toBe('not_found');
      expect(missing.error?.message).toMatch(/create one first with patch_pad_create/);
      const noBatch = await ask('c1', { op: 'reply', padId: pad.id, text: 'hi' });
      expect(noBatch.ok).toBe(false);
      expect(noBatch.error?.message).toMatch(/no open batch for this pad/);
      const bad = await ask('c1', {
        op: 'create',
        name: 'Empty',
        files: [{ path: 'notes.txt', base64: b64('x') }],
      });
      expect(bad.ok).toBe(false);
      expect(bad.error?.message).toMatch(/no .html files/);
    } finally {
      await built.app.close();
    }
  });

  it("an update naming a bad path is refused before it removes the Pad's existing files", async () => {
    const { built, ask, create } = await makeApp();
    try {
      const pad = await create();
      const res = await ask('c1', {
        op: 'update',
        padId: pad.id,
        files: [
          { path: 'index.html', base64: b64(PAGE.replace('Credit', 'Changed')) },
          { path: '../escape.html', base64: b64(PAGE) },
        ],
      });
      expect(res.ok).toBe(false);
      const file = await built.app.inject({ method: 'GET', url: `${pad.frameUrl}f/index.html` });
      expect(file.statusCode).toBe(200);
      expect(file.body).toContain('Credit');
    } finally {
      await built.app.close();
    }
  });

  it('an update whose pad.json names a missing file is refused and leaves the Pad updatable', async () => {
    const { built, ask, create } = await makeApp();
    try {
      const pad = await create();
      const bad = await ask('c1', {
        op: 'update',
        padId: pad.id,
        files: [
          {
            path: 'pad.json',
            base64: b64(JSON.stringify({ screens: [{ name: 'A', path: 'gone.html' }] })),
          },
        ],
      });
      expect(bad.ok).toBe(false);
      expect(bad.error?.message).toMatch(/is not a file in the pad/);
      const file = await built.app.inject({ method: 'GET', url: `${pad.frameUrl}f/index.html` });
      expect(file.statusCode).toBe(200);
      const good = await ask('c1', {
        op: 'update',
        padId: pad.id,
        files: [{ path: 'index.html', base64: b64(PAGE) }],
      });
      expect(good.ok).toBe(true);
    } finally {
      await built.app.close();
    }
  });

  it("Patch's own UI (bearer) lists, creates from captured screens, offers them as a library, renames and deletes", async () => {
    const { built, auth, create } = await makeApp();
    try {
      expect((await built.app.inject({ method: 'GET', url: '/api/pads' })).statusCode).toBe(401);
      const made = await built.app.inject({
        method: 'POST',
        url: '/api/pads',
        headers: auth,
        payload: {
          name: 'Chat header',
          app: 'Patch',
          device: 'desktop',
          chatId: 'c1',
          screens: [{ name: 'Chat', html: PAGE, width: 1400 }],
        },
      });
      expect(made.statusCode, made.body).toBe(200);
      const pad = made.json();
      expect(pad).toMatchObject({ name: 'Chat header', app: 'Patch', working: false, pending: 0 });
      expect(pad.screens.map((s: { name: string }) => s.name)).toEqual(['Chat']);
      expect(pad.screens[0].width).toBe(1400); // a captured screen keeps the width it was photographed at

      const noChat = await built.app.inject({
        method: 'POST',
        url: '/api/pads',
        headers: auth,
        payload: { name: 'x', chatId: 'ghost' },
      });
      expect(noChat.statusCode).toBe(400);

      // Blank starts with one empty screen.
      const blank = await built.app.inject({
        method: 'POST',
        url: '/api/pads',
        headers: auth,
        payload: { name: 'Scratch', chatId: 'c2' },
      });
      expect(blank.json().screens).toHaveLength(1);

      // The library offers the captured screens, and a new pad can start from one.
      const lib = (
        await built.app.inject({ method: 'GET', url: '/api/pads/library', headers: auth })
      ).json();
      expect(lib.apps).toEqual([
        { app: 'Patch', screens: [expect.objectContaining({ padId: pad.id, name: 'Chat' })] },
      ]);
      const from = await built.app.inject({
        method: 'POST',
        url: '/api/pads',
        headers: auth,
        payload: {
          name: 'Derived',
          app: 'Patch',
          chatId: 'c1',
          from: [{ padId: pad.id, screenId: 'chat' }],
        },
      });
      expect(from.statusCode, from.body).toBe(200);
      const derivedFile = await built.app.inject({
        method: 'GET',
        url: `${from.json().frameUrl}f/lib-${pad.id}/cap-chat.html`,
      });
      expect(derivedFile.body).toContain('Credit');

      // Adding a captured screen to an existing pad.
      const added = await built.app.inject({
        method: 'POST',
        url: `/api/pads/${pad.id}/screens`,
        headers: auth,
        payload: { screens: [{ name: 'Chat', html: PAGE }] },
      });
      expect(added.json().screens.map((s: { name: string }) => s.name)).toEqual(['Chat', 'Chat']);
      expect(added.json().screens[1].id).not.toBe(added.json().screens[0].id);

      const renamed = await built.app.inject({
        method: 'PATCH',
        url: `/api/pads/${pad.id}`,
        headers: auth,
        payload: { name: 'Header v2', device: 'phone' },
      });
      expect(renamed.json()).toMatchObject({ name: 'Header v2', device: 'phone' });

      expect(
        (await built.app.inject({ method: 'DELETE', url: `/api/pads/${pad.id}`, headers: auth }))
          .statusCode,
      ).toBe(204);
      expect(
        (await built.app.inject({ method: 'GET', url: `/api/pads/${pad.id}`, headers: auth }))
          .statusCode,
      ).toBe(404);
      void create;
    } finally {
      await built.app.close();
    }
  });

  it('refuses malformed captured screens with a 400, writing none of them', async () => {
    const { built, auth } = await makeApp();
    try {
      const made = await built.app.inject({
        method: 'POST',
        url: '/api/pads',
        headers: auth,
        payload: { name: 'Shapes', chatId: 'c1', screens: [{ name: 'Chat', html: PAGE }] },
      });
      expect(made.statusCode, made.body).toBe(200);
      const pad = made.json();
      const captures = (): string[] =>
        readdirSync(dir, { recursive: true })
          .map(String)
          .filter((f) => /cap-[^/]*\.html$/.test(f));
      const before = captures();

      for (const screens of [
        [null],
        [{ name: 5, html: PAGE }],
        [{ name: 'Good', html: PAGE }, { name: 'Bad' }],
        5,
        { name: 'Chat', html: PAGE },
      ]) {
        const res = await built.app.inject({
          method: 'POST',
          url: `/api/pads/${pad.id}/screens`,
          headers: auth,
          payload: { screens },
        });
        expect(res.statusCode, JSON.stringify(screens)).toBe(400);
        expect(res.json().error).toBe('each screen needs a name and html');
      }
      // Not even the good screen that came before the bad one reached disk.
      expect(captures()).toEqual(before);
      const after = await built.app.inject({
        method: 'GET',
        url: `/api/pads/${pad.id}`,
        headers: auth,
      });
      expect(after.json().screens).toHaveLength(1);

      const create = await built.app.inject({
        method: 'POST',
        url: '/api/pads',
        headers: auth,
        payload: { name: 'Broken', chatId: 'c1', screens: [null] },
      });
      expect(create.statusCode).toBe(400);
      expect(create.json().error).toBe('each screen needs a name and html');
    } finally {
      await built.app.close();
    }
  });

  it('draws card thumbnails for every screen in the background', async () => {
    const { built, auth } = await makeApp();
    try {
      const made = await built.app.inject({
        method: 'POST',
        url: '/api/pads',
        headers: auth,
        payload: { name: 'Thumb', chatId: 'c1', screens: [{ name: 'A', html: PAGE }] },
      });
      const id = made.json().id;
      let thumb: string | null = null;
      for (let i = 0; i < 100 && !thumb; i++) {
        await new Promise((r) => setTimeout(r, 150));
        thumb = (
          await built.app.inject({ method: 'GET', url: `/api/pads/${id}`, headers: auth })
        ).json().thumbUrl;
      }
      expect(thumb).toMatch(/\/thumb\/a\.png/);
      const png = await built.app.inject({ method: 'GET', url: thumb! });
      expect(png.statusCode).toBe(200);
      expect(png.headers['content-type']).toBe('image/png');
    } finally {
      await built.app.close();
    }
  }, 30_000);
  it('a captured screen is read back by the chat it was taken for and by no other; none is an error', async () => {
    const { built, auth, ask } = await makeApp();
    try {
      const none = await ask('c1', { op: 'capture' });
      expect(none.ok).toBe(false);
      expect(none.error?.message).toContain('no capture for this chat yet');

      const bad = await built.app.inject({
        method: 'POST',
        url: '/api/captures',
        headers: auth,
        payload: { surface: 'web', route: '/', viewport: { width: 10, height: 10 } },
      });
      expect(bad.statusCode).toBe(400);
      const anon = await built.app.inject({ method: 'POST', url: '/api/captures', payload: {} });
      expect(anon.statusCode).toBe(401);

      const ok = await built.app.inject({
        method: 'POST',
        url: '/api/captures',
        headers: auth,
        payload: {
          surface: 'web',
          chatId: 'c1',
          route: '/chat/c1',
          viewport: { width: 1200, height: 800 },
          html: '<h1>Real</h1>',
          css: 'h1{color:red}',
        },
      });
      expect(ok.statusCode).toBe(200);

      const res = await ask('c1', { op: 'capture', surface: 'web' });
      expect(res.ok, JSON.stringify(res.error)).toBe(true);
      const r = res.result as {
        meta: { id: string; route: string };
        files: { path: string; base64: string }[];
      };
      expect(r.meta.route).toBe('/chat/c1');
      expect(r.files.map((f) => f.path).sort()).toEqual(['page.html', 'real.css']);
      expect(
        Buffer.from(r.files.find((f) => f.path === 'real.css')!.base64, 'base64').toString(),
      ).toBe('h1{color:red}');

      const phone = await ask('c1', { op: 'capture', surface: 'phone' });
      expect(phone.ok).toBe(false);
      const other = await ask('c2', { op: 'capture' });
      expect(other.ok).toBe(false);
      expect(JSON.stringify(other)).not.toContain('Real');
    } finally {
      await built.app.close();
    }
  }, 30_000);
});
