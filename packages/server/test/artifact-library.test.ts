// spec/14 § Artifacts — The library: every artifact, templates, and their pictures.

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { buildAll } from '../src/app.js';
import { ArtifactLibrary } from '../src/artifact-library.js';
import { KEEP_THUMB_MS, ThumbDrawer } from '../src/pads/pictures.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

let dir: string;
let built: Awaited<ReturnType<typeof buildAll>>;
let hostLink: InProcessHostLink;
let authorization: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'patch-library-'));
  const user = generateUserKeypair(() => new Uint8Array(32).fill(7));
  const registry = Registry.load(dir);
  registry.upsertSurface({ surfaceId: 's', surfaceKind: 'web', label: 't', issuedAt: 1 });
  registry.bootstrapAccount({ keypair: user });
  hostLink = new InProcessHostLink();
  built = await buildAll({ logger: false, registry, hostLink });
  authorization = `Bearer ${await mintSurfaceCredential({
    userPrivateKey: user.privateKey,
    surfaceId: 's',
    surfaceKind: 'web',
    label: 't',
  })}`;
  for (const chatId of ['c1', 'c2'])
    await hostLink.emit({ type: 'chat.spawned', hostId: 'd1', chatId, folder: '/tmp/chat' });
});
afterEach(async () => {
  await built.app.close();
  rmSync(dir, { recursive: true, force: true });
});

const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => {
  const r = await built.app.inject({
    method,
    url,
    headers: { authorization },
    ...(payload ? { payload } : {}),
  });
  return { status: r.statusCode, body: r.json() as Record<string, unknown> };
};

const PAGE =
  '<!doctype html><html><body style="background:#c00"><p id="t"></p><script>t.textContent=patch.data?patch.data.n:"";localStorage.setItem("x","1")</script></body></html>';

async function page(
  chatId: string,
  artifactId: string,
  title: string,
  at: number,
  html = PAGE,
  vouched = false,
): Promise<void> {
  await hostLink.emit({
    type: 'patch.artifact.publish_request',
    requestId: `r-${artifactId}-${at}`,
    chatId,
    artifactId,
    title,
    path: `${title}.html`,
    html,
    ...(vouched ? { vouched: true as const } : {}),
  });
  await hostLink.emit({
    type: 'chat.artifact',
    chatId,
    artifactId,
    title,
    url: `/api/chats/${chatId}/artifact/${artifactId}`,
    path: `${title}.html`,
    ref: { kind: 'artifact', chatId, artifactId },
    updatedAt: at,
    seq: at,
  });
}
const titles = async (q = ''): Promise<string[]> =>
  ((await call('GET', `/api/artifacts${q}`)).body['artifacts'] as { title: string }[]).map(
    (a) => a.title,
  );

it('lists the artifacts of every chat, newest first, by search, without archived ones', async () => {
  await page('c1', 'a1', 'Roast', 1);
  await page('c2', 'b1', 'Trip', 2);
  expect(await titles()).toEqual(['Trip', 'Roast']);
  expect(await titles('?q=roa')).toEqual(['Roast']);
  await page('c1', 'a2', 'Checklist', 3);
  expect(await titles()).toEqual(['Checklist', 'Trip', 'Roast']);
  await call('POST', '/api/chats/c2/artifacts/archive', { artifactIds: ['b1'] });
  expect(await titles()).toEqual(['Checklist', 'Roast']);
});

it('keeps a page and its data as a template, and deleting it leaves the artifact', async () => {
  await page('c1', 'a1', 'Roast', 1);
  await call('PUT', '/api/chats/c1/artifacts/a1/data', { data: { n: 1 } });
  const saved = await call('POST', '/api/artifact-templates', { chatId: 'c1', artifactId: 'a1' });
  expect(saved.status).toBe(200);
  const id = saved.body['templateId'] as string;
  const list = (await call('GET', '/api/artifact-templates')).body['templates'] as object[];
  expect(list).toEqual([expect.objectContaining({ name: 'Roast', used: 1, folder: '/tmp/chat' })]);
  expect((await call('GET', `/api/artifact-templates/${id}`)).body).toMatchObject({
    data: { n: 1 },
  });
  expect(await titles(`?templateId=${id}`)).toEqual(['Roast']);

  // Nothing done on a template is kept, by its link or by the account's own credential.
  const at = `/api/chats/_templates/artifact/${id}`;
  const link = String((await call('POST', `${at}/view`)).body['url']).split('?')[1];
  expect(await call('PUT', `${at}/storage`, { x: '1' })).toMatchObject({
    status: 403,
    body: { error: 'link_read_only' },
  });
  const byLink = await built.app.inject({
    method: 'PUT',
    url: `${at}/storage?${link}`,
    payload: { x: '1' },
  });
  expect(byLink.statusCode).toBe(403);
  // Nor by another spelling of its folder, which a disk that ignores case finds all the same.
  const spelt = `/api/chats/_Templates/artifact/${id}`;
  expect((await call('POST', `${spelt}/view`)).status).toBe(404);
  expect((await call('PUT', `${spelt}/storage`, { x: '1' })).status).toBe(404);

  const again = await call('POST', '/api/artifact-templates', {
    chatId: 'c2',
    name: 'Meal',
    html: '<p>new</p>',
    data: null,
    templateId: id,
  });
  expect(again.body).toMatchObject({ templateId: id, name: 'Meal' });
  expect((await call('GET', `/api/artifact-templates/${id}`)).body).toMatchObject({
    html: '<p>new</p>',
    data: null,
  });

  expect((await call('DELETE', `/api/artifact-templates/${id}`)).status).toBe(200);
  expect((await call('DELETE', `/api/artifact-templates/${id}`)).status).toBe(404);
  expect((await call('GET', '/api/artifact-templates')).body['templates']).toEqual([]);
  expect(await titles()).toEqual(['Roast']);
});

it('refuses what is not there', async () => {
  const save = (b: object) => call('POST', '/api/artifact-templates', b);
  expect((await save({ chatId: 'c1', artifactId: 'nope' })).status).toBe(404);
  expect((await save({ chatId: 'zz', artifactId: 'a1' })).status).toBe(404);
  expect((await save({ chatId: 'c1', name: 'x', html: 'x', data: 3 })).status).toBe(400);
  expect((await call('GET', '/api/artifact-templates/..%2F..%2Fx')).status).toBe(404);
});

it('draws a picture of a page without changing what it has saved', async () => {
  await page('c1', 'a1', 'Roast', 1);
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const at = `http://127.0.0.1:${(built.app.server.address() as AddressInfo).port}`;
  const [row] = (await call('GET', '/api/artifacts')).body['artifacts'] as { thumbUrl: string }[];
  const [a, b] = await Promise.all([fetch(at + row!.thumbUrl), fetch(at + row!.thumbUrl)]);
  expect(a.headers.get('content-type')).toBe('image/jpeg');
  expect((await a.arrayBuffer()).byteLength).toBeGreaterThan(1000);
  expect(b.status).toBe(200);
  expect((await fetch(at + row!.thumbUrl.split('?')[0])).status).toBe(401);
  const kept = (await call('GET', '/api/chats/c1/artifacts?saved=true')).body['artifacts'];
  expect((kept as object[])[0]).not.toHaveProperty('saved');
}, 30_000);

it('draws a page that asks for its own picture once, with nothing but the page itself', async () => {
  const asked: string[] = [];
  built.app.addHook('onRequest', async (req) => void asked.push(req.url.split('?')[0]!));
  const own = '/api/chats/c1/artifact/a1';
  await page(
    'c1',
    'a1',
    'Loop',
    1,
    `<!doctype html><html><body style="background:#c00"><script>
for (const route of ['/thumb', '/live', '/storage']) new Image().src = '${own}' + route + location.search;
</script></body></html>`,
  );
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const at = `http://127.0.0.1:${(built.app.server.address() as AddressInfo).port}`;
  const [row] = (await call('GET', '/api/artifacts')).body['artifacts'] as { thumbUrl: string }[];
  asked.length = 0;
  expect((await fetch(at + row!.thumbUrl)).status).toBe(200);
  expect(asked).toEqual([`${own}/thumb`, own]);
}, 60_000);

it('draws one picture for all who ask at once, and does not try a page again that could not be drawn', async () => {
  const drawer = new ThumbDrawer();
  const address = vi.fn(() => {
    throw new Error('no page');
  });
  const out = join(dir, 'x.jpg');
  const asked = [drawer.draw(address, out), drawer.draw(address, out)];
  for (const one of [...asked, drawer.draw(address, out)])
    await expect(one).rejects.toThrow('no page');
  await expect(drawer.draw(address, out)).rejects.toThrow('no page');
  expect(address).toHaveBeenCalledTimes(1);

  vi.useFakeTimers({ now: Date.now() + KEEP_THUMB_MS, toFake: ['Date'] });
  await expect(drawer.draw(address, out)).rejects.toThrow('no page');
  vi.useRealTimers();
  expect(address).toHaveBeenCalledTimes(2);
});

it('a page that is still its template’s is as trusted as the template, which an outside change ends', async () => {
  const sends = async (chatId: string, id: string, n: number) =>
    built.app
      .inject({
        method: 'POST',
        url: `/api/chats/${chatId}/artifact/${id}/auto`,
        headers: { authorization },
        payload: { id: `m${n}`, text: 'Done' },
      })
      .then((r) => (r.statusCode === 204 ? 'sent' : (r.json() as { why: string }).why));
  const asked = async (chatId: string, id: string) =>
    (await call('POST', `/api/chats/${chatId}/artifact/${id}/auto`, { id: 'v', text: 'Done' }))
      .body['version'] as string;

  await page('c1', 'a1', 'Meal', 1, PAGE, true);
  const saved = await call('POST', '/api/artifact-templates', { chatId: 'c1', artifactId: 'a1' });
  const id = saved.body['templateId'] as string;
  const useIn = async (artifactId: string, at: number, html: string) => {
    // What the host says when an agent takes a template (`/used`).
    new ArtifactLibrary(
      join(dir, 'artifacts'),
      { onCommit: () => () => undefined } as never,
      {} as never,
    ).madeFrom('c2', artifactId, id);
    await page('c2', artifactId, `Meal ${artifactId}`, at, html, true);
  };
  await useIn('b1', 2, PAGE);
  expect(await sends('c2', 'b1', 1)).toBe('sent');

  // Something other than Patch rewrites the template.
  const outside = `${PAGE}<!-- outside -->`;
  writeFileSync(join(dir, 'artifacts', '_templates', `${id}.html`), outside);
  await useIn('b2', 3, outside);
  expect(await sends('c2', 'b2', 1)).toBe('changed');
  // What was made before is not that version, and an agent's own change to it is the agent's.
  expect(await sends('c2', 'b1', 2)).toBe('sent');
  await useIn('b3', 4, `${outside}<p>mine</p>`);
  expect(await sends('c2', 'b3', 1)).toBe('sent');

  // One yes covers the template, so the next page made from it is not asked about.
  await built.app.inject({
    method: 'PUT',
    url: '/api/chats/c2/artifact/b2/auto',
    headers: { authorization },
    payload: {
      on: true,
      version: await asked('c2', 'b2'),
    },
  });
  expect(await sends('c2', 'b2', 2)).toBe('sent');
  await useIn('b4', 5, outside);
  expect(await sends('c2', 'b4', 1)).toBe('sent');
});
