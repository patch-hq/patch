// The artifact sign-in page sends the browser's stored credential to the address it was built with.
// These are the links that used to choose that address (spec/14 § Artifacts — Sharing).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import type { WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { whyNotFromHost } from '../src/host-link.js';
import { Registry } from '../src/registry.js';
import { signInPage } from '../src/signin-page.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

/** Chat ids, as they appear in the link, that a browser resolves to another path. */
const STEERING = [
  '%252e%252e%5C%252e%252e%5Capi%5Cauth%5Csignin%5CREQ%5Capprove%3F',
  '.%09.%5Cauth%5Csignin%5CREQ%5Capprove%3F',
  '%5C%5Cevil.example%5C',
  'x%3Fy',
  'x%23y',
  '%3C%21--%3Cscript%3E',
  '.',
];
const REAL = [
  '01MAY88BVR0M57JMW9DYNSFSYH',
  '0208f1aa-00b2-4b2e-85e4-0123456789ab',
  'thread_manager',
  'jobchat-j_01MAM71X92Z2XP41BQF18PQPJH-6jGVrXxQXHVRQhXc',
  '_templates',
];

describe('artifact sign-in page: where the credential goes', () => {
  let dir: string;
  let built: Awaited<ReturnType<typeof buildAll>>;
  let hostLink: InProcessHostLink;
  let authorization: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-steer-'));
    const user = generateUserKeypair(() => new Uint8Array(32).fill(7));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-a', surfaceKind: 'web', label: 'a', issuedAt: 1 });
    authorization = `Bearer ${await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-a',
      surfaceKind: 'web',
      label: 'a',
    })}`;
    hostLink = new InProcessHostLink();
    built = await buildAll({ logger: false, registry, hostLink });
  });
  afterAll(async () => {
    await built.app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const open = (chatId: string) =>
    built.app.inject({
      method: 'GET',
      url: `/api/chats/${chatId}/artifact/ab`,
      headers: { accept: 'text/html' },
    });

  it.each(STEERING)('serves no page that could post elsewhere for %s', async (chatId) => {
    const res = await open(chatId);
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain('<script');
  });

  it.each(REAL)('still serves the page for the real id %s', async (chatId) => {
    const res = await open(chatId);
    expect(res.statusCode).toBe(401);
    expect(res.body).toContain(`"/api/chats/${chatId}/artifact/ab"`);
  });

  it('refuses such an id on every route that takes a chat from its address', async () => {
    const bad = '%252e%252e%5Cx';
    for (const [method, path] of [
      ['GET', `/api/chats/${bad}`],
      ['POST', `/api/chats/${bad}/stop`],
      ['POST', `/api/chats/${bad}/attachments/detach`],
      ['GET', `/api/chats/${bad}/attachment/ABC`],
      ['GET', `/api/chats/${bad}/artifact/ab/thumb`],
      ['POST', `/api/chats/${bad}/artifact/ab/view`],
      ['DELETE', `/api/batch/members/${bad}`],
    ] as const) {
      const res = await built.app.inject({ method, url: path, headers: { authorization } });
      expect([path, res.statusCode, res.json()]).toEqual([
        path,
        404,
        { error: 'chat_not_found', message: 'a chat id is letters, digits, _ and -' },
      ]);
    }
  });

  it('makes no chat with such an id for a surface', async () => {
    const res = await built.app.inject({
      method: 'POST',
      url: '/api/chats',
      headers: { authorization },
      payload: { hostId: 'd1', folder: '/x', chatId: '../../x' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'invalid body', issues: [{ path: ['chatId'] }] });
  });

  it('takes no chat with such an id from a host', () => {
    const spawned = (chatId: string) =>
      whyNotFromHost(
        { type: 'chat.spawned', hostId: 'd1', chatId, folder: '/x' } as WireEvent,
        'd1',
      );
    for (const id of ['../../x', '..', 'a\\b', 'a/b', '%2e%2e', '']) {
      expect(spawned(id)).toBe('a chat id is letters, digits, _ and -');
    }
    for (const id of REAL) expect(spawned(id)).toBeNull();
  });

  it('refuses to store a page published under such an id', async () => {
    await hostLink.emit({
      type: 'patch.artifact.publish_request',
      requestId: 'r1',
      chatId: '%2e%2e\\x',
      artifactId: 'ab',
      title: 't',
      path: 'p.html',
      html: '<p>x</p>',
    });
    await expect
      .poll(() => hostLink.sent.map((s) => s.event))
      .toContainEqual(expect.objectContaining({ requestId: 'r1', ok: false }));
    expect(existsSync(join(dir, 'artifacts', '%2e%2e\\x'))).toBe(false);
  });

  it('limits how often one caller may approve sign-ins', async () => {
    const approve = () =>
      built.app.inject({
        method: 'POST',
        url: '/api/auth/signin/none/approve',
        headers: { authorization },
      });
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await approve()).statusCode);
    expect(codes).toEqual([...Array<number>(10).fill(404), 429]);
  });
});

describe('sign-in page script', () => {
  /** Runs the page's script as a signed-in browser whose server answers `url`. */
  async function run(url: unknown) {
    const html = signInPage('/api/chats/c1/artifact/ab', '/app/chats/c1/artifacts/ab', 'n1');
    const script = /<script nonce="n1">([\s\S]*)<\/script>/.exec(html)![1]!;
    const posted: string[] = [];
    const went: string[] = [];
    const title = { textContent: '' };
    const page = {
      URL,
      localStorage: { getItem: () => 'jwt' },
      document: { getElementById: (id: string) => (id === 'title' ? title : { textContent: '' }) },
      fetch: async (to: string) => {
        posted.push(to);
        return { ok: true, json: async () => ({ url }) };
      },
      location: { origin: 'https://patch.example', replace: (to: string) => went.push(to) },
    };
    vm.runInNewContext(script, page);
    await new Promise((r) => setTimeout(r, 0));
    return { posted, went, title: title.textContent };
  }

  it('goes to the link for its own resource', async () => {
    const r = await run('/api/chats/c1/artifact/ab?link=w.1');
    expect(r.posted).toEqual(['/api/chats/c1/artifact/ab/view']);
    expect(r.went).toEqual(['https://patch.example/api/chats/c1/artifact/ab?link=w.1']);
  });

  it.each([
    'javascript:alert(1)',
    'https://evil.example/api/chats/c1/artifact/ab?link=w.1',
    '//evil.example/api/chats/c1/artifact/ab',
    '/api/chats/c1/artifact/../../../x',
    '/api/chats/c2/artifact/ab?link=w.1',
    undefined,
  ])('goes nowhere when answered %s', async (url) => {
    const r = await run(url);
    expect(r.went).toEqual([]);
    expect(r.title).toBe('Could not sign you in');
  });

  it('cannot have its script closed by the address it is given', () => {
    const html = signInPage('/x</script><script>alert(1)</script>', '/app', 'n1');
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html.match(/<\/script>/g)).toHaveLength(1);
  });
});
