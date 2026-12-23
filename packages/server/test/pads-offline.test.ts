// Pads offline (spec/12 § Offline) in a REAL browser: the editor of a Pad that was opened
// reopens with no network and keeps the edits it holds, and they reach the server once when
// the network returns. The design itself does not render offline: its frame is sandboxed,
// outside any worker, so the stage says it opens when back online. So does a Pad never opened.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Browser, Page } from 'playwright';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import type { WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { padWriteUrl } from './helpers/pad-write-url.js';

const home = (title: string) =>
  `<!doctype html><html><head><title>${title}</title><link rel="stylesheet" href="look.css"></head>
<body style="margin:0;font:20px system-ui"><h1 id="t" style="margin:40px">Credit</h1></body></html>`;
const b64 = (s: string): string => Buffer.from(s).toString('base64');

describe('pad editor offline', () => {
  let dir: string;
  let browser: Browser;
  let built: Awaited<ReturnType<typeof buildAll>>;
  let link: InProcessHostLink;
  let base: string;
  let bearer: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-pad-offline-'));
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
  const newPad = async (): Promise<string> => {
    const requestId = `create-${++n}`;
    await link.emit({
      type: 'patch.pad.request',
      requestId,
      chatId: 'c1',
      op: 'create',
      name: `Offline ${n}`,
      files: [
        { path: 'index.html', base64: b64(home('Home')) },
        { path: 'other.html', base64: b64(home('Other')) },
        { path: 'look.css', base64: b64('h1 { color: teal }') },
      ],
    } as WireEvent);
    for (let i = 0; i < 200; i++) {
      const hit = link.sent.find(
        (x) => x.event.type === 'patch.pad.response' && x.event.requestId === requestId,
      );
      const res = hit?.event as Extract<WireEvent, { type: 'patch.pad.response' }> | undefined;
      if (res) {
        const { id } = res.result as { id: string };
        return `${base}${await padWriteUrl(built.app, bearer, id)}`;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('no pad created');
  };

  const changes = async (frameUrl: string): Promise<{ kind: string }[]> =>
    ((await (await fetch(`${frameUrl}api`)).json()) as { changes: { kind: string }[] }).changes;

  const cached = (page: Page): Promise<string[]> =>
    page.evaluate(`(async () => {
      const names = (await caches.keys()).filter((k) => k.startsWith('pad:'));
      const keys = await Promise.all(
        names.map(async (k) => (await (await caches.open(k)).keys()).map((r) => r.url)),
      );
      return keys.flat();
    })()`) as Promise<string[]>;

  /** Open the Pad and wait until the worker holds the editor and the Pad's state, and controls the page. */
  const openAndWarm = async (page: Page, frameUrl: string): Promise<void> => {
    await page.goto(frameUrl);
    await page.frameLocator('#frame').locator('#t').waitFor();
    await page.evaluate('navigator.serviceWorker.ready');
    // The page is controlled once the worker has claimed it; reloads then go through it.
    await page.reload();
    await page.frameLocator('#frame').locator('#t').waitFor();
    expect(await page.evaluate('!!navigator.serviceWorker.controller')).toBe(true);
    await expect
      .poll(async () => {
        const urls = await cached(page);
        return ['api', 'editor.js', 'frame-link.js', 'marks.css'].every((p) =>
          urls.some((u) => u.endsWith('/' + p)),
        );
      })
      .toBe(true);
  };

  it('the editor reopens offline with its held edit, the design waits for the link, and the edit lands once', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await openAndWarm(page, frameUrl);
    // The worker keeps none of the design's own files.
    expect((await cached(page)).filter((u) => u.includes('/f/'))).toEqual([]);

    await ctx.setOffline(true);
    const design = page.frameLocator('#frame');
    const box = (await design.locator('#t').boundingBox())!;
    await page.mouse.click(box.x + 10, box.y + box.height / 2);
    await page.keyboard.press('Delete');
    await expect.poll(() => page.locator('#count').textContent()).toBe('1');
    await design.locator('#t').waitFor({ state: 'hidden' });
    expect(await changes(frameUrl)).toEqual([]);

    // The edit is held on the device: the editor opens with it after a reload, with no design.
    await page.reload();
    await expect.poll(() => page.locator('#count').textContent()).toBe('1');
    await expect
      .poll(() => page.locator('#dead').textContent())
      .toBe("Opens when you're back online");
    expect(await page.locator('#dead').isVisible()).toBe(true);

    await ctx.setOffline(false);
    await expect.poll(async () => (await changes(frameUrl)).map((c) => c.kind)).toEqual(['delete']);
    await expect
      .poll(() =>
        page.evaluate("localStorage.getItem('pad.queue.' + location.pathname.split('/')[3])"),
      )
      .toBe('[]');
    // The design comes back on its own, with the edit replayed on it.
    await design.locator('#t').waitFor({ state: 'hidden' });
    expect(await page.locator('#dead').isVisible()).toBe(false);
    await page.waitForTimeout(3500);
    expect((await changes(frameUrl)).map((c) => c.kind)).toEqual(['delete']);
    await ctx.close();
  }, 60_000);

  it('an edit unsent after an hour is shown as not sent and goes with Send again', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await openAndWarm(page, frameUrl);
    await ctx.setOffline(true);
    await page.clock.install();
    const design = page.frameLocator('#frame');
    const box = (await design.locator('#t').boundingBox())!;
    await page.mouse.click(box.x + 10, box.y + box.height / 2);
    await page.keyboard.press('Delete');
    await expect.poll(() => page.locator('#count').textContent()).toBe('1');

    await page.clock.fastForward('01:01:00');
    await expect
      .poll(() => page.locator('#held').textContent())
      .toContain('Not sent within an hour');
    await expect.poll(() => page.locator('#count').textContent()).toBe('0');

    await ctx.setOffline(false);
    await page.getByRole('button', { name: 'Send again' }).click();
    await expect.poll(async () => (await changes(frameUrl)).map((c) => c.kind)).toEqual(['delete']);
    await ctx.close();
  }, 60_000);

  it('a Pad this device never opened says it opens when back online', async () => {
    const opened = await newPad();
    const never = await newPad();
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await openAndWarm(page, opened);
    await ctx.setOffline(true);
    await page.goto(never);
    expect(await page.locator('body').textContent()).toContain("Opens when you're back online");
    await ctx.close();
  }, 60_000);
});
