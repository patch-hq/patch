// Links for the files a surface shows with an element that cannot send a header
// (spec/01 § Links): who may ask for one, what one opens, and when it stops.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import type { WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { MEDIA_LINK_WINDOW_MS } from '../src/media-links.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

// As once no surface below protocol 21 may connect: the bare and `?sig=` forms are shut.
vi.mock('@patch/wire', async (load) => ({ ...(await load<object>()), MIN_SURFACE_PROTOCOL: 21 }));

const BOUNDARY = '----patchmedialinks';
const ARTIFACT = '/api/chats/c1/artifact/a1';

describe('media links', () => {
  let dir: string;
  let built: Awaited<ReturnType<typeof buildAll>>;
  let auth: { authorization: string };
  let expiredAuth: { authorization: string };
  let chatFile: string;
  let draftFile: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-media-links-'));
    const user = generateUserKeypair(() => new Uint8Array(32).fill(41));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf', surfaceKind: 'web', label: 'web', issuedAt: 1 });
    const surface = {
      userPrivateKey: user.privateKey,
      surfaceId: 'srf',
      surfaceKind: 'web' as const,
      label: 'web',
    };
    auth = { authorization: `Bearer ${await mintSurfaceCredential(surface)}` };
    const past = Math.floor(Date.now() / 1000) - 1000;
    expiredAuth = {
      authorization: `Bearer ${await mintSurfaceCredential({ ...surface, now: past, expiresAt: past + 1 })}`,
    };

    const hostLink = new InProcessHostLink();
    const send = hostLink.send.bind(hostLink);
    hostLink.send = (surfaceId: string, event: WireEvent): boolean => {
      const sent = send(surfaceId, event);
      if (event.type === 'patch.attachment.store_request') {
        void hostLink.emit({
          type: 'patch.attachment.store_response',
          requestId: event.requestId,
          ok: true,
          path: `/tmp/${event.id}`,
        });
      }
      return sent;
    };
    built = await buildAll({ logger: false, registry, hostLink });
    await hostLink.emit({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/tmp/chat' });
    await hostLink.emit({
      type: 'patch.artifact.publish_request',
      requestId: 'r1',
      chatId: 'c1',
      artifactId: 'a1',
      title: 'Page',
      path: 'page.html',
      html: '<p>page</p>',
    });
    await vi.waitFor(() =>
      expect(hostLink.sent.map((s) => s.event.type)).toContain('patch.artifact.publish_response'),
    );

    const png = await sharp({
      create: { width: 1000, height: 500, channels: 3, background: '#c33' },
    })
      .png()
      .toBuffer();
    const upload = async (path: string): Promise<string> => {
      const res = await built.app.inject({
        method: 'POST',
        url: path,
        headers: { ...auth, 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
        payload: Buffer.concat([
          Buffer.from(
            `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\n` +
              'Content-Type: image/png\r\n\r\n',
          ),
          png,
          Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
        ]),
      });
      expect(res.statusCode).toBe(200);
      return (res.json() as { ref: { url: string } }).ref.url;
    };
    chatFile = await upload('/api/chats/c1/attachment');
    draftFile = await upload('/api/new-chat-drafts/draft-1/attachment');
  });

  afterEach(async () => {
    vi.useRealTimers();
    await built.app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const get = (url: string, headers: Record<string, string> = {}) =>
    built.app.inject({ method: 'GET', url, headers });
  const ask = (payload: object, headers: Record<string, string> = auth) =>
    built.app.inject({ method: 'POST', url: '/api/media/links', headers, payload });
  async function mint(...paths: string[]): Promise<string[]> {
    const res = await ask({ paths });
    expect(res.statusCode).toBe(200);
    const { links } = res.json() as { links: Record<string, string> };
    return paths.map((p) => links[p]!);
  }

  it('refuses a stored file asked for with neither a credential nor a link', async () => {
    for (const path of [chatFile, draftFile]) {
      for (const url of [path, `${path}?sig=${'0'.repeat(64)}`]) {
        const res = await get(url);
        expect(res.statusCode).toBe(401);
        expect(res.json()).toEqual({ error: 'unauthenticated' });
      }
      expect((await get(path, auth)).statusCode).toBe(200);
    }
  });

  it('mints only for a credential', async () => {
    expect((await ask({ paths: [chatFile] }, {})).statusCode).toBe(401);
    expect((await ask({ paths: [chatFile] }, expiredAuth)).statusCode).toBe(401);
  });

  it('opens its own file, at any width', async () => {
    for (const path of [chatFile, draftFile]) {
      const [url] = await mint(path);
      expect(url!.startsWith(`${path}?link=r.`)).toBe(true);
      expect((await get(url!)).statusCode).toBe(200);
      // A draft's file is only served whole; the link still opens it with a width asked.
      const thumb = await get(`${url}&w=480`);
      expect(thumb.statusCode).toBe(200);
      expect((await sharp(thumb.rawPayload).metadata()).width).toBe(path === chatFile ? 480 : 1000);
    }
  });

  it('opens nothing else, and nothing once tampered with', async () => {
    const [url] = await mint(chatFile);
    const query = new URL(url!, 'http://x').search;
    expect((await get(`${draftFile}${query}`)).statusCode).toBe(401);
    expect((await get(url!.replace(/.$/, (c) => (c === '0' ? '1' : '0')))).statusCode).toBe(401);
    // A bad credential is not rescued by a good link.
    expect((await get(url!, { authorization: 'Bearer nonsense' })).statusCode).toBe(401);
  });

  it('keeps one address within a window, then expires', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // The next window, so the credential made for this test is still good.
    const start = (Math.floor(Date.now() / MEDIA_LINK_WINDOW_MS) + 1) * MEDIA_LINK_WINDOW_MS;
    vi.setSystemTime(start);
    const [url] = await mint(chatFile);
    vi.setSystemTime(start + MEDIA_LINK_WINDOW_MS - 1);
    expect(await mint(chatFile)).toEqual([url]);
    vi.setSystemTime(start + 2 * MEDIA_LINK_WINDOW_MS);
    const late = await get(url!);
    expect(late.statusCode).toBe(401);
    expect(late.json()).toEqual({ error: 'credential expired' });
  });

  it('names an expired credential, so the surface renews it', async () => {
    const res = await get(chatFile, expiredAuth);
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'credential expired' });
    expect((await get(draftFile, expiredAuth)).json()).toEqual({ error: 'credential expired' });
  });

  it('mints a blob path', async () => {
    const path = `/api/chats/c1/blob/${'a'.repeat(64)}`;
    const [url] = await mint(path);
    expect(url!.startsWith(`${path}?link=`)).toBe(true);
  });

  it('refuses a blob link moved to another chat, for the same hash', async () => {
    const hash = 'a'.repeat(64);
    const [url] = await mint(`/api/chats/c1/blob/${hash}`);
    const moved = await get(url!.replace('/chats/c1/', '/chats/c2/'));
    expect(moved.statusCode).toBe(401);
    expect(moved.json()).toEqual({ error: 'unauthenticated' });
  });

  it('refuses a body or a path it has no link for', async () => {
    expect((await ask({ paths: [] })).statusCode).toBe(400);
    expect((await ask({})).statusCode).toBe(400);
    for (const path of [
      '/api/auth/me',
      `${ARTIFACT}/storage`,
      `${chatFile}?w=1`,
      `https://elsewhere.example${chatFile}`,
    ]) {
      const res = await ask({ paths: [chatFile, path] });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'not_a_file_path', path });
    }
  });

  it('gives an artifact a link that reads, cannot save, and ends when sharing is stopped', async () => {
    const [url] = await mint(ARTIFACT);
    expect((await get(url!)).statusCode).toBe(200);
    const write = await built.app.inject({
      method: 'PUT',
      url: `${ARTIFACT}/storage${new URL(url!, 'http://x').search}`,
      headers: { 'content-type': 'text/plain' },
      payload: '{}',
    });
    expect(write.statusCode).toBe(403);
    expect(write.json()).toEqual({ error: 'link_read_only' });

    await built.app.inject({ method: 'DELETE', url: `${ARTIFACT}/share`, headers: auth });
    const off = await get(url!);
    expect(off.statusCode).toBe(401);
    expect(off.json()).toEqual({ error: 'link_revoked' });
  });
});
