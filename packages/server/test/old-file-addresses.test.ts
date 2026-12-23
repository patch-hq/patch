// Those surfaces load an attachment by its bare address and an artifact by the
// `?sig=` on its card (spec/01 § Links).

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

const BOUNDARY = '----patchmedialinks';
const ARTIFACT = '/api/chats/c1/artifact/a1';

describe('files while a surface below protocol 21 may connect', () => {
  let dir: string;
  let built: Awaited<ReturnType<typeof buildAll>> & { hostLink: InProcessHostLink };
  let auth: { authorization: string };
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
    built = { ...(await buildAll({ logger: false, registry, hostLink })), hostLink };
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
  it('serves an attachment by its bare address, but not behind a link that does not open', async () => {
    for (const path of [chatFile, draftFile]) {
      expect((await get(path)).statusCode).toBe(200);
      expect((await get(`${path}?link=r.1.0.${'a'.repeat(43)}`)).statusCode).toBe(401);
    }
  });

  it('hands a publish a `?sig=` address that opens the page and saves its state', async () => {
    const published = built.hostLink.sent.find(
      (s) => s.event.type === 'patch.artifact.publish_response',
    )!.event as Extract<WireEvent, { type: 'patch.artifact.publish_response' }>;
    const url = published.url!;
    expect(url).toMatch(/\?sig=[0-9a-f]{64}$/);
    expect((await get(url)).statusCode).toBe(200);
    const write = await built.app.inject({
      method: 'PUT',
      url: url.replace('?', '/storage?'),
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(write.statusCode).toBe(204);
    expect((await get(`${ARTIFACT}?sig=${'0'.repeat(64)}`)).statusCode).toBe(401);
  });

  it('ends the `?sig=` address once sharing has been turned off for that artifact', async () => {
    const published = built.hostLink.sent.find(
      (s) => s.event.type === 'patch.artifact.publish_response',
    )!.event as Extract<WireEvent, { type: 'patch.artifact.publish_response' }>;
    const url = published.url!;
    const off = await built.app.inject({
      method: 'DELETE',
      url: `${ARTIFACT}/share`,
      headers: auth,
    });
    expect(off.statusCode).toBe(200);
    const page = await get(url);
    expect(page.statusCode).toBe(401);
    expect(page.json()).toEqual({ error: 'link_revoked' });
    const write = await built.app.inject({
      method: 'PUT',
      url: url.replace('?', '/storage?'),
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(write.statusCode).toBe(401);
  });
});
