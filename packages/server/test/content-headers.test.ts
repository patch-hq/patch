// Every route that returns agent- or host-authored bytes ends in
// `serveContent` (spec/01 § Serving content). The type table is tested on its
// own; then each content route is walked with every kind of declared type and
// must answer with exactly what the table says.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LightMyRequestResponse } from 'fastify';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { CONTENT_CSP, type WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { contentPolicy } from '../src/http/content.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

describe('the content type table', () => {
  it.each([
    // declared, sent as, sandboxed, inline
    ['text/html', 'text/html', true, false],
    ['text/html; charset=utf-8', 'text/html; charset=utf-8', true, false],
    ['TEXT/HTML', 'TEXT/HTML', true, false],
    ['application/xhtml+xml', 'application/xhtml+xml', true, false],
    ['application/json', 'application/json', true, false],
    ['application/zip', 'application/zip', true, false],
    ['text/plain', 'text/plain', true, true],
    ['text/plain; charset=utf-8', 'text/plain; charset=utf-8', true, true],
    ['image/png', 'image/png', true, true],
    ['image/svg+xml', 'image/svg+xml', true, true],
    ['video/mp4', 'video/mp4', false, true],
    ['audio/wav', 'audio/wav', false, true],
    ['audio/x+xml', 'audio/x+xml', true, false],
    ['VIDEO/x+XML; charset=utf-8', 'VIDEO/x+XML; charset=utf-8', true, false],
    ['application/pdf', 'application/pdf', false, true],
    ['Application/PDF', 'Application/PDF', false, true],
    ['application/pdf+html', 'application/pdf+html', true, false],
    ['', 'application/octet-stream', true, false],
    ['html', 'application/octet-stream', true, false],
    ['text/html\r\nx-injected: 1', 'application/octet-stream', true, false],
    ['video/mp4, text/html', 'application/octet-stream', true, false],
  ])('%j is sent as %j (sandbox %s, inline %s)', (declared, type, sandbox, inline) => {
    expect(contentPolicy(declared)).toEqual({ type, sandbox, inline });
  });
});

const BYTES = Buffer.from('<script>parent.localStorage</script>');
const DECLARED = ['text/html', 'image/svg+xml', 'text/plain', 'video/mp4', 'application/pdf', '?'];

/** A host that answers every content request with `BYTES` under the type the test declares. */
class FakeHost extends InProcessHostLink {
  mime = '';
  private answer(event: WireEvent, hostId: string): void {
    const base = { hostId, ok: true as const };
    const data = BYTES.toString('base64');
    if (event.type === 'patch.blob.request') {
      const r = { type: 'patch.blob.response' as const, requestId: event.requestId };
      void this.emit({ ...r, ...base, mime: this.mime, data }, hostId);
    } else if (event.type === 'patch.tts.request') {
      const r = { type: 'patch.tts.response' as const, requestId: event.requestId };
      void this.emit({ ...r, ...base, mime: this.mime, data }, hostId);
    } else if (event.type === 'patch.host_files.request') {
      const r = { type: 'patch.host_files.response' as const, requestId: event.requestId };
      void this.emit(
        { ...r, ...base, path: event.path, size: 1, version: 'v1', dataBase64: data },
        hostId,
      );
    } else if (event.type === 'patch.attachment.store_request') {
      const r = { type: 'patch.attachment.store_response' as const, requestId: event.requestId };
      void this.emit({ ...r, ok: true, path: `/tmp/${event.id}` }, hostId);
    }
  }
  override sendTo(hostId: string, surfaceId: string, event: WireEvent): boolean {
    const sent = super.sendTo(hostId, surfaceId, event);
    this.answer(event, hostId);
    return sent;
  }
  override send(surfaceId: string, event: WireEvent): boolean {
    const sent = super.send(surfaceId, event);
    this.answer(event, 'd1');
    return sent;
  }
}

describe('content routes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'patch-content-'));
  const link = new FakeHost();
  let app: Awaited<ReturnType<typeof buildAll>>['app'];
  let auth: { authorization: string };
  let n = 0;

  beforeAll(async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(35));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf', surfaceKind: 'web', label: 'web', issuedAt: 1 });
    registry.setDaemonKey({ hostId: 'd1', publicKey: user.publicKey, issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf',
      surfaceKind: 'web',
      label: 'web',
    });
    auth = { authorization: `Bearer ${jwt}` };
    const built = await buildAll({ logger: false, registry, hostLink: link });
    app = built.app;
    await link.emit({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/tmp/chat' });
    await built.chatState.settled();
  });
  afterAll(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const sha = (): string => (++n).toString(16).padStart(64, '0');

  async function publish(
    over: Partial<Extract<WireEvent, { type: 'patch.artifact.publish_request' }>>,
  ): Promise<string> {
    const requestId = `r${++n}`;
    await link.emit({
      type: 'patch.artifact.publish_request',
      requestId,
      chatId: 'c1',
      artifactId: sha().slice(-12),
      title: 't',
      path: 'out/x',
      ...over,
    });
    for (;;) {
      const hit = link.sent.find(
        (s) =>
          s.event.type === 'patch.artifact.publish_response' && s.event.requestId === requestId,
      );
      if (hit) return (hit.event as { url: string }).url;
      await new Promise((r) => setImmediate(r));
    }
  }

  async function upload(url: string, mime: string): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url,
      headers: { ...auth, 'content-type': 'multipart/form-data; boundary=b' },
      payload: Buffer.concat([
        Buffer.from(
          `--b\r\nContent-Disposition: form-data; name="file"; filename="f"\r\nContent-Type: ${mime}\r\n\r\n`,
        ),
        BYTES,
        Buffer.from('\r\n--b--\r\n'),
      ]),
    });
    return (res.json() as { ref: { url: string } }).ref.url;
  }

  interface ContentRoute {
    name: string;
    /** An agent, host or uploader declares the type; otherwise the route fixes it. */
    declares: boolean;
    fixedType?: string;
    get: (declared: string) => Promise<LightMyRequestResponse>;
  }

  const ROUTES: ContentRoute[] = [
    {
      name: 'artifact page',
      declares: false,
      fixedType: 'text/html; charset=utf-8',
      get: async () => app.inject({ url: await publish({ html: '<html></html>' }), headers: auth }),
    },
    {
      name: 'artifact raw',
      declares: true,
      get: async (contentType) =>
        app.inject({
          url: await publish({ raw: { contentType, base64: BYTES.toString('base64') } }),
          headers: auth,
        }),
    },
    {
      name: 'chat attachment',
      declares: true,
      get: async (mime) =>
        app.inject({ url: await upload('/api/chats/c1/attachment', mime), headers: auth }),
    },
    {
      name: 'new-chat draft attachment',
      declares: true,
      get: async (mime) =>
        app.inject({
          url: await upload('/api/new-chat-drafts/draft-1/attachment', mime),
          headers: auth,
        }),
    },
    {
      name: 'blob',
      declares: true,
      get: async (mime) => {
        link.mime = mime;
        return app.inject({ url: `/api/chats/c1/blob/${sha()}`, headers: auth });
      },
    },
    {
      name: 'context blob',
      declares: true,
      get: async (mime) => {
        link.mime = mime;
        const hash = sha();
        await link.emit({
          type: 'chat.context',
          chatId: 'c1',
          seq: n,
          hash: `h${n}`,
          manifest: {
            provider: 'claude',
            capturedAt: n,
            items: [
              {
                id: 'f',
                kind: 'file',
                owner: 'user',
                grade: 'listed',
                label: 'f',
                source: '/f',
                hash,
              },
            ],
          },
        } as WireEvent);
        return app.inject({ url: `/api/chats/c1/context/blob/${hash}`, headers: auth });
      },
    },
    {
      name: 'read aloud',
      declares: true,
      get: async (mime) => {
        link.mime = mime;
        return app.inject({
          method: 'POST',
          url: '/api/chats/c1/tts',
          headers: auth,
          payload: { text: 'hi' },
        });
      },
    },
    {
      name: 'host file raw',
      declares: false,
      fixedType: 'image/svg+xml',
      get: async () => app.inject({ url: '/api/hosts/d1/files/raw?path=/a/x.svg', headers: auth }),
    },
  ];

  const cases = ROUTES.flatMap((route) =>
    (route.declares ? DECLARED : [route.fixedType as string]).map(
      (declared) => [route.name, declared, route] as const,
    ),
  );

  it.each(cases)('%s declared %j', async (_name, declared, route) => {
    const res = await route.get(declared);
    const policy = contentPolicy(declared);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe(policy.type);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cache-control']).toEqual(expect.any(String));
    expect(res.headers['content-security-policy']).toBe(policy.sandbox ? CONTENT_CSP : undefined);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('is no script of the app’s own pages, only of a page in its own sandbox', async () => {
    const contentType = 'text/javascript';
    const url = await publish({ raw: { contentType, base64: BYTES.toString('base64') } });
    const asked = async (site: string, dest: string) => {
      const as = { 'sec-fetch-site': site, 'sec-fetch-dest': dest };
      return (await app.inject({ url, headers: { ...auth, ...as } })).statusCode;
    };
    for (const dest of ['script', 'worker', 'sharedworker', 'serviceworker', 'audioworklet'])
      expect([dest, await asked('same-origin', dest)]).toEqual([dest, 403]);
    expect(await asked('cross-site', 'script')).toBe(200);
    expect(await asked('same-origin', 'empty')).toBe(200);
  });
});
