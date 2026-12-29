// Pad sharing (spec/14 § Pads — Sharing): a read-only view of a Pad for people
// without a Patch credential, by unguessable link or fully public.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import type { WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

const PAGE = `<!doctype html><html><head><title>Home</title></head><body><h1>Credit</h1></body></html>`;
const b64 = (s: string): string => Buffer.from(s).toString('base64');

describe('pad sharing', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-padshare-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  async function setup() {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(7));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const hostLink = new InProcessHostLink();
    const built = await buildAll({ logger: false, registry, hostLink });
    await hostLink.emit({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/tmp/chat' });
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
    await hostLink.emit({
      type: 'patch.pad.request',
      requestId: 'r1',
      chatId: 'c1',
      op: 'create',
      name: 'Care screens',
      app: 'Dog Log',
      device: 'phone',
      files: [{ path: 'index.html', base64: b64(PAGE) }],
    } as WireEvent);
    let id = '';
    for (let i = 0; i < 300 && !id; i++) {
      const hit = hostLink.sent.find((s) => s.event.type === 'patch.pad.response');
      if (hit) id = (hit.event as any).result.id;
      else await new Promise((r) => setTimeout(r, 10));
    }
    expect(id).not.toBe('');
    const share = (body: Record<string, unknown>) =>
      built.app.inject({ method: 'PATCH', url: `/api/pads/${id}`, headers: auth, payload: body });
    return { built, id, auth, share };
  }

  it('a Pad is private until shared: no share URL, no public route', async () => {
    const { built, id, auth } = await setup();
    try {
      const v = await built.app.inject({ method: 'GET', url: `/api/pads/${id}`, headers: auth });
      expect(v.json().share).toBeNull();
      const r = await built.app.inject({ method: 'GET', url: `/api/shared/${id}` });
      expect(r.statusCode).toBe(401);
    } finally {
      await built.app.close();
    }
  });

  it('sharing needs a credential', async () => {
    const { built, id } = await setup();
    try {
      const r = await built.app.inject({
        method: 'PATCH',
        url: `/api/pads/${id}`,
        payload: { share: 'public' },
      });
      expect(r.statusCode).toBe(401);
    } finally {
      await built.app.close();
    }
  });

  it('a share is a link that reads and cannot write, and a new link ends the old one', async () => {
    const { built, id, auth, share } = await setup();
    try {
      const on = (await share({ share: 'link' })).json();
      expect(on.share.mode).toBe('link');
      const url: string = on.share.url;
      expect(url).toMatch(new RegExp(`^/api/padx/${id}/r\\.[0-9a-z.]+\\.[\\w-]{43}/$`));
      // Asking again while it is shared keeps the link.
      expect((await share({ share: 'link' })).json().share.url).toBe(url);

      const page = await built.app.inject({ method: 'GET', url });
      expect(page.statusCode).toBe(200);
      expect(page.body).not.toContain('id="frame"'); // not the editor
      const state = await built.app.inject({ method: 'GET', url: `${url}api` });
      expect(state.json()).toMatchObject({ name: 'Care screens', screens: [{ name: 'Home' }] });
      expect(JSON.stringify(state.json())).not.toContain('changes');
      const file = await built.app.inject({ method: 'GET', url: `${url}f/index.html` });
      expect(file.body).toContain('Credit');
      // The design runs in an opaque origin, away from Patch's own.
      expect(file.headers['content-security-policy']).toContain('sandbox');
      // It records no change and reaches nothing kept for the editor.
      const change = await built.app.inject({
        method: 'POST',
        url: `${url}api/changes`,
        payload: { screen: 'index', kind: 'delete', target: 'h1' },
      });
      expect(change.statusCode).toBe(403);
      expect(change.json()).toEqual({ error: 'link_read_only' });
      expect(
        (await built.app.inject({ method: 'POST', url: `${url}api/screens` })).statusCode,
      ).toBe(403);
      expect(
        (await built.app.inject({ method: 'GET', url: `${url}thumb/index.png` })).statusCode,
      ).toBe(403);
      // Sending is not a link's to do at all.
      expect((await built.app.inject({ method: 'POST', url: `${url}api/send` })).statusCode).toBe(
        403,
      );
      expect(
        (await built.app.inject({ method: 'POST', url: `/api/pads/${id}/send` })).statusCode,
      ).toBe(401);
      // Escaping the pad is refused.
      const esc = await built.app.inject({ method: 'GET', url: `${url}f/..%2f..%2fpad.json` });
      expect(esc.statusCode).toBeGreaterThanOrEqual(400);

      const before = (
        await built.app.inject({ method: 'GET', url: `/api/pads/${id}`, headers: auth })
      ).json().frameUrl as string;
      const rotated = (await share({ share: 'link', rotate: true })).json();
      expect(rotated.share.url).not.toBe(url);
      expect((await built.app.inject({ method: 'GET', url })).json()).toEqual({
        error: 'link_revoked',
      });
      const told = await built.app.inject({ method: 'GET', url, headers: { accept: 'text/html' } });
      expect(told.body).toContain('This link was turned off.');
      expect((await built.app.inject({ method: 'GET', url: rotated.share.url })).statusCode).toBe(
        200,
      );
      // Every link made before goes with it; the surface is handed a new editor link.
      expect((await built.app.inject({ method: 'GET', url: before })).statusCode).toBe(401);
      expect(rotated.frameUrl).not.toBe(before);
      expect((await built.app.inject({ method: 'GET', url: rotated.frameUrl })).statusCode).toBe(
        200,
      );
    } finally {
      await built.app.close();
    }
  });

  it('a share stops after thirty days and says so; turning sharing off closes it', async () => {
    const { built, id, auth, share } = await setup();
    try {
      const on = (await share({ share: 'public' })).json();
      expect(on.share.mode).toBe('public');
      expect((await built.app.inject({ method: 'GET', url: on.share.url })).statusCode).toBe(200);
      const realNow = Date.now;
      Date.now = () => realNow() + 31 * 24 * 3600 * 1000;
      try {
        expect((await built.app.inject({ method: 'GET', url: on.share.url })).json()).toEqual({
          error: 'link_expired',
        });
        const v = await built.app.inject({ method: 'GET', url: `/api/pads/${id}`, headers: auth });
        expect(v.json().share).toBeNull();
        const again = (await share({ share: 'public' })).json();
        expect(again.share.url).not.toBe(on.share.url);
        expect((await built.app.inject({ method: 'GET', url: again.share.url })).statusCode).toBe(
          200,
        );
        const off = (await share({ share: 'private' })).json();
        expect(off.share).toBeNull();
        expect((await built.app.inject({ method: 'GET', url: again.share.url })).json()).toEqual({
          error: 'link_revoked',
        });
      } finally {
        Date.now = realNow;
      }
    } finally {
      await built.app.close();
    }
  });

  it('a share keeps the `/api/shared/` address its random token gave it until it expires, and none by its id', async () => {
    const { built, id, auth } = await setup();
    try {
      const record = join(dir, 'pads', id, 'pad.json');
      const stored = JSON.parse(readFileSync(record, 'utf8'));
      const token = 'ab'.repeat(16);
      const exp = Date.now() + 30 * 24 * 3600 * 1000;
      writeFileSync(record, JSON.stringify({ ...stored, share: { mode: 'link', token, exp } }));
      const moved = await built.app.inject({ method: 'GET', url: `/api/shared/${token}/` });
      expect(moved.statusCode).toBe(302);
      const to = moved.headers.location as string;
      expect(to).toMatch(new RegExp(`^/api/padx/${id}/r\\.`));
      expect((await built.app.inject({ method: 'GET', url: to })).statusCode).toBe(200);
      const v = await built.app.inject({ method: 'GET', url: `/api/pads/${id}`, headers: auth });
      expect(v.json().share).toEqual({ mode: 'link', url: to });
      // The pad id is not a way in for a link share.
      expect(
        (await built.app.inject({ method: 'GET', url: `/api/shared/${id}/` })).statusCode,
      ).toBe(401);
      const realNow = Date.now;
      Date.now = () => realNow() + 31 * 24 * 3600 * 1000;
      try {
        const late = await built.app.inject({ method: 'GET', url: `/api/shared/${token}/` });
        expect(
          (await built.app.inject({ method: 'GET', url: late.headers.location as string })).json(),
        ).toEqual({ error: 'link_expired' });
      } finally {
        Date.now = realNow;
      }

      // Nor for a public one, whose id is its name and can be guessed; and reading a share does not renew it.
      for (const old of [{ mode: 'public' }, { mode: 'public', exp, token: id }]) {
        const before = JSON.stringify({ ...stored, share: old });
        writeFileSync(record, before);
        const byId = await built.app.inject({ method: 'GET', url: `/api/shared/${id}/` });
        expect(byId.statusCode).toBe(401);
        expect(readFileSync(record, 'utf8')).toBe(before);
      }
    } finally {
      await built.app.close();
    }
  });

  it('refuses an unknown share mode', async () => {
    const { built, share } = await setup();
    try {
      expect((await share({ share: 'everyone' })).statusCode).toBe(400);
    } finally {
      await built.app.close();
    }
  });
});
