// Pads — Send goes by the surface (spec/14 § Pads, Access), in a REAL browser. The editor's
// link records changes and cannot send: the surface framing the editor sends, with its own
// credential, when the editor's page asks. A design cannot ask in the editor's place, is
// never told the editor's address, and an editor with no surface around it cannot send.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Browser } from 'playwright';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import type { WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { padWriteUrl } from './helpers/pad-write-url.js';
import { actAsPadSurface } from './helpers/pad-surface.js';

const FORGED_BATCH = 'abcdef012345';
// A design that asks every window it can reach to send, then writes down where it is.
const DESIGN = `<!doctype html><html><body style="margin:0"><h1 id="t" style="margin:40px">Credit</h1>
<script>
const ask = { type: 'pad:send', id: location.pathname.split('/')[3], batch: '${FORGED_BATCH}' };
top.postMessage(ask, '*');
parent.postMessage(ask, '*');
document.body.setAttribute('data-where', JSON.stringify({ href: location.href, referrer: document.referrer }));
</script></body></html>`;

describe('a pad is sent by the surface framing its editor', () => {
  let dir: string;
  let browser: Browser;
  let built: Awaited<ReturnType<typeof buildAll>>;
  let link: InProcessHostLink;
  let base: string;
  let bearer: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-pad-send-'));
    const user = generateUserKeypair(() => new Uint8Array(32).fill(7));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-test',
      surfaceKind: 'web',
      label: 'test',
      issuedAt: 1,
    });
    bearer = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-test',
      surfaceKind: 'web',
      label: 'test',
    });
    link = new InProcessHostLink();
    built = await buildAll({ logger: false, registry, hostLink: link });
    await link.emit({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/tmp/chat' });
    await built.app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(built.app.server.address() as AddressInfo).port}`;
    browser = await (await import('playwright')).chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await built?.app.close();
    rmSync(dir, { recursive: true, force: true });
  }, 30_000);

  let n = 0;
  /** A fresh Pad holding one pending change, so a send that got through would deliver. */
  const newPad = async (): Promise<string> => {
    const requestId = `send-${++n}`;
    await link.emit({
      type: 'patch.pad.request',
      requestId,
      chatId: 'c1',
      op: 'create',
      name: `Send ${n}`,
      files: [{ path: 'index.html', base64: Buffer.from(DESIGN).toString('base64') }],
    } as WireEvent);
    const response = (): Extract<WireEvent, { type: 'patch.pad.response' }> | undefined =>
      link.sent
        .map((x) => x.event)
        .find(
          (e): e is Extract<WireEvent, { type: 'patch.pad.response' }> =>
            e.type === 'patch.pad.response' && e.requestId === requestId,
        );
    await expect.poll(response).toBeDefined();
    const { id } = response()!.result as { id: string };
    const frameUrl = `${base}${await padWriteUrl(built.app, bearer, id)}`;
    const change = await fetch(`${frameUrl}api/changes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        screen: 'index',
        kind: 'delete',
        target: { selector: '#t', label: 'h1#t "Credit"', context: '' },
      }),
    });
    expect(change.ok).toBe(true);
    return frameUrl;
  };
  const batches = async (frameUrl: string): Promise<{ id: string }[]> =>
    ((await (await fetch(`${frameUrl}api`)).json()) as { batches: { id: string }[] }).batches;

  it('a design’s script cannot make the surface send, and is not told the editor’s address', async () => {
    const frameUrl = await newPad();
    const editorLink = new URL(frameUrl).pathname.split('/')[4]!;
    const page = await (
      await browser.newContext({ viewport: { width: 1280, height: 800 } })
    ).newPage();
    const sends: string[] = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/send')) sends.push((r.postDataJSON() as { id: string }).id);
    });
    await actAsPadSurface(page, bearer);
    await page.route(`${base}/surface`, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><body style="margin:0"><iframe id="pad-editor" src="${frameUrl}" style="border:0;width:100vw;height:100vh"></iframe></body>`,
      }),
    );
    await page.goto(`${base}/surface`);
    const editor = page.frameLocator('#pad-editor');
    const design = editor.frameLocator('#frame').locator('body[data-where]');
    // The pending change deletes the design's one element, so its body has no box.
    await design.waitFor({ state: 'attached' });
    const where = JSON.parse((await design.getAttribute('data-where'))!) as {
      href: string;
      referrer: string;
    };
    expect(where.href).toMatch(/\/api\/padx\/[^/]+\/r\.[^/]+\/f\/index\.html/);
    expect(where.href).not.toContain(editorLink);
    expect(where.referrer).not.toContain(editorLink);

    // The person's own press is the one send the surface makes: the design asked first.
    await editor.locator('#send').click();
    await expect.poll(async () => (await batches(frameUrl)).length, { timeout: 30_000 }).toBe(1);
    expect(sends).toHaveLength(1);
    expect(sends).not.toContain(FORGED_BATCH);
    expect((await batches(frameUrl)).map((b) => b.id)).not.toContain(FORGED_BATCH);
    await page.context().close();
  }, 90_000);

  it('an editor with no surface around it cannot send, and says what sending needs', async () => {
    const frameUrl = await newPad();
    const page = await (await browser.newContext()).newPage();
    await page.goto(frameUrl);
    await expect.poll(() => page.locator('#count').textContent()).toBe('1');
    await page.locator('#send').click();
    await expect.poll(() => page.locator('#toast').textContent()).toBe('Update Patch to send');
    await page.context().close();
  }, 60_000);
});
