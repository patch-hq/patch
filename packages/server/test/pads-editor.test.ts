// Pads — the editor in a REAL browser (spec/14 § Pads): Playwright drives the
// editor the server serves, desktop with a mouse and a phone-sized touch
// context, against a real listening server. Edits land in the shared store, the
// Send button delivers the batch into the owning chat, and a second browser
// looking at the same Pad sees the same pending changes.

// Names the browser gives the functions Playwright runs in the page.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare const MutationObserver: any;

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Browser, devices as devicesT } from 'playwright';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import type { WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { padWriteUrl } from './helpers/pad-write-url.js';
import { actAsPadSurface } from './helpers/pad-surface.js';

const home = (title: string) =>
  `<!doctype html><html><head><title>${title}</title></head><body style="margin:0;font:20px system-ui">
<h1 id="t" style="margin:40px 40px 20px">Credit</h1>
<p id="p" style="margin:0 40px">Some body text</p>
<button id="b" style="margin:40px;padding:12px 24px">Go</button></body></html>`;

describe('pad editor in a browser', () => {
  let dir: string;
  let browser: Browser;
  let pw: { devices: typeof devicesT; chromium: typeof import('playwright').chromium };
  let built: Awaited<ReturnType<typeof buildAll>>;
  let link: InProcessHostLink;
  let base: string;
  let bearer: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-pad-e2e-'));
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
    pw = await import('playwright');
    browser = await pw.chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await built?.app.close();
    rmSync(dir, { recursive: true, force: true });
  }, 30_000);

  let n = 0;
  /** A fresh Pad (two screens) — each test owns one, so a retry never inherits state. */
  const newPad = async (extraFiles: { path: string; base64: string }[] = []): Promise<string> => {
    const requestId = `create-${++n}`;
    await link.emit({
      type: 'patch.pad.request',
      requestId,
      chatId: 'c1',
      op: 'create',
      name: `Care screens ${n}`,
      files: [
        { path: 'index.html', base64: Buffer.from(home('Home')).toString('base64') },
        { path: 'other.html', base64: Buffer.from(home('Other')).toString('base64') },
        ...extraFiles,
      ],
    } as WireEvent);
    for (let i = 0; i < 200; i++) {
      const hit = link.sent.find(
        (x) => x.event.type === 'patch.pad.response' && x.event.requestId === requestId,
      );
      const res = hit?.event as Extract<WireEvent, { type: 'patch.pad.response' }> | undefined;
      if (res) {
        expect(res.ok).toBe(true);
        const { id } = res.result as { id: string };
        return `${base}${await padWriteUrl(built.app, bearer, id)}`;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('no pad created');
  };

  const pending = async (
    frameUrl: string,
  ): Promise<{ id: string; kind: string; status: string }[]> => {
    const r = await fetch(`${frameUrl}api`);
    return ((await r.json()) as { changes: { id: string; kind: string; status: string }[] })
      .changes;
  };

  it('desktop: dragging a box with the mouse selects what it encloses', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1800, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    const design = page.frameLocator('#frame');
    await design.locator('#t').waitFor();
    const box = (await design.locator('#t').boundingBox())!;
    await page.mouse.move(box.x - 30, box.y - 10);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
    await expect.poll(() => design.locator('.marquee').isVisible()).toBe(true);
    await page.mouse.move(box.x + box.width + 10, box.y + box.height + 4, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => design.locator('.marquee').isVisible()).toBe(false);
    await expect.poll(() => design.locator('.sel-label').textContent()).toContain('Credit');
    await page.keyboard.press('Delete');
    await expect.poll(async () => (await pending(frameUrl)).map((c) => c.kind)).toEqual(['delete']);
    await ctx.close();
  });

  it('desktop: double-clicking a small element edits it, even when the 2nd click lands on a corner handle', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    const design = page.frameLocator('#frame');
    await design.locator('#b').waitFor();
    const box = (await design.locator('#b').boundingBox())!;
    const x = box.x + box.width - 2;
    const y = box.y + box.height - 2;
    await page.mouse.click(x, y); // selects; the handles now sit under this point
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 1, y + 1); // a hand never holds perfectly still
    await page.mouse.up();
    await expect.poll(() => design.locator('#b').getAttribute('contenteditable')).not.toBeNull();
    const after = (await design.locator('#b').boundingBox())!;
    expect(Math.round(after.width)).toBe(Math.round(box.width));
    expect(Math.round(after.height)).toBe(Math.round(box.height));
    expect((await pending(frameUrl)).map((c) => c.kind)).toEqual([]);
    await ctx.close();
  });

  it('phone: a double-tap on text is finished inside the design, so the keyboard can rise', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ ...pw.devices['Pixel 7'] });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    const design = page.frameLocator('#frame');
    await design.locator('#t').waitFor();
    const box = (await design.locator('#t').boundingBox())!;
    const at = [box.x + 10, box.y + box.height / 2] as const;
    await page.touchscreen.tap(...at);
    await page.touchscreen.tap(...at);
    await expect.poll(() => design.locator('#t').getAttribute('contenteditable')).not.toBe(null);
    // Android shows the keyboard only for a focus made under the document's own tap.
    const tapped = await design
      .locator('#t')
      .evaluate(
        () =>
          (navigator as unknown as { userActivation: { hasBeenActive: boolean } }).userActivation
            .hasBeenActive,
      );
    expect(tapped).toBe(true);
    await ctx.close();
  });

  it('desktop: double-clicking a group steps into the element under the pointer, without editing the whole group', async () => {
    const html = `<!doctype html><html><body style="margin:0;font:20px system-ui">
<div id="g" style="margin:40px;padding:20px;width:400px"><h2 id="gh" style="margin:0 0 20px">Heading</h2><p id="gp" style="margin:0">Inner text</p></div></body></html>`;
    const manifest = { screens: [{ id: 'grp', name: 'Group', path: 'group.html', width: 800 }] };
    const frameUrl = await newPad([
      { path: 'group.html', base64: Buffer.from(html).toString('base64') },
      { path: 'pad.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
    ]);
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    const design = page.frameLocator('#frame');
    await design.locator('#g').waitFor();
    const box = (await design.locator('#g').boundingBox())!;
    // Padding of the group: selects the group itself.
    await page.mouse.click(box.x + 6, box.y + 6);
    await expect.poll(() => design.locator('.sel-label').textContent()).toContain('div');
    const inner = (await design.locator('#gp').boundingBox())!;
    await page.mouse.dblclick(inner.x + 10, inner.y + inner.height / 2);
    await expect.poll(() => design.locator('#gp').getAttribute('contenteditable')).not.toBeNull();
    expect(await design.locator('#g').getAttribute('contenteditable')).toBeNull();
    expect(await design.locator('#gh').getAttribute('contenteditable')).toBeNull();
    // Double-clicking the group's own padding edits nothing.
    await page.keyboard.press('Escape');
    await page.mouse.click(box.x + 6, box.y + 6);
    await page.mouse.dblclick(box.x + 6, box.y + 6);
    expect(await design.locator('#g').getAttribute('contenteditable')).toBeNull();
    expect((await pending(frameUrl)).map((c) => c.kind)).toEqual([]);
    await ctx.close();
  });

  it('desktop: clicking text in a tinted main pane beside a sidebar picks the text, not the pane', async () => {
    const html = `<!doctype html><html><body style="margin:0;font:20px system-ui;display:flex;height:100vh">
<nav style="width:260px;background:#eee"></nav><main id="m" style="flex:1;background:#fafafa;padding:40px"><p id="mp" style="margin:0">Agent reply</p></main></body></html>`;
    const manifest = { screens: [{ id: 'pane', name: 'Pane', path: 'pane.html', width: 1280 }] };
    const frameUrl = await newPad([
      { path: 'pane.html', base64: Buffer.from(html).toString('base64') },
      { path: 'pad.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
    ]);
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    const design = page.frameLocator('#frame');
    await design.locator('#mp').waitFor();
    const p = (await design.locator('#mp').boundingBox())!;
    await page.mouse.click(p.x + 10, p.y + p.height / 2);
    await expect.poll(() => design.locator('.sel-label').textContent()).toContain('p');
    expect(await design.locator('.sel-label').textContent()).not.toContain('main');
    await ctx.close();
  });

  it('desktop: a long screen name wraps and leaves the dot and count in place', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    await page.frameLocator('#frame').locator('#t').waitFor();
    await expect.poll(() => page.locator('#screens button:not(.add-screen)').count()).toBe(2);
    const fit = await page.evaluate(() => {
      const btn = document.querySelector('#screens button:not(.add-screen)') as HTMLElement;
      btn.querySelector('span')!.textContent =
        'A very long screen title that has to wrap onto two lines';
      const out: Record<string, boolean> = {};
      for (const tag of ['i', 'b']) {
        btn.querySelector('i,b')?.remove();
        const m = document.createElement(tag);
        if (tag === 'i') m.className = 'new-dot';
        else m.textContent = '3';
        btn.appendChild(m);
        const r = m.getBoundingClientRect();
        const br = btn.getBoundingClientRect();
        out[tag] = r.right <= br.right && r.left >= br.left && (tag === 'b' || r.width === 8);
      }
      return out;
    });
    expect(fit).toEqual({ i: true, b: true });
    await ctx.close();
  });

  it('desktop: + adds a blank screen, opens it, and every device sees it', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    await page.frameLocator('#frame').locator('#t').waitFor();
    await expect.poll(() => page.locator('#screens button:not(.add-screen)').count()).toBe(2);
    await page.locator('#addScreen').click();
    await expect.poll(() => page.locator('#screens button:not(.add-screen)').count()).toBe(3);
    await expect.poll(() => page.locator('#screens button.on').textContent()).toContain('Screen 3');
    const api = (await (await fetch(`${frameUrl}api`)).json()) as { screens: { name: string }[] };
    expect(api.screens.map((x) => x.name)).toEqual(['Home', 'Other', 'Screen 3']);
    // The blank screen is editable: a note lands on it, not on another screen.
    await page.keyboard.press('n');
    await page.mouse.click(400, 300);
    await page.keyboard.type('Start here');
    await page.keyboard.press('Enter');
    const notedScreens = async () => {
      const pad = (await (await fetch(`${frameUrl}api`)).json()) as {
        changes: { screen: string }[];
      };
      return pad.changes.map((c) => c.screen);
    };
    await expect.poll(notedScreens, { timeout: 15_000 }).toEqual(['screen-3']);
    await ctx.close();
  });

  it('desktop: the Add text tool puts a new text element in the clicked container and sends it as a change', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    const design = page.frameLocator('#frame');
    await design.locator('#p').waitFor();
    await page.locator('[data-tool="addtext"]').click();
    const pbox = (await design.locator('#p').boundingBox())!;
    await page.mouse.click(pbox.x + 40, pbox.y + 5);
    await page.keyboard.type('Brand new line');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await pending(frameUrl)).map((c) => c.kind)).toEqual(['add']);
    await expect
      .poll(() => design.locator('#p [data-pad-add]').textContent())
      .toBe('Brand new line');
    // Another device replays it too.
    const other = await (
      await browser.newContext({ viewport: { width: 1280, height: 800 } })
    ).newPage();
    await other.goto(frameUrl);
    await expect
      .poll(() => other.frameLocator('#frame').locator('[data-pad-add]').textContent())
      .toBe('Brand new line');
    await ctx.close();
  });

  it('phone: a 1440-wide screen is scaled to fit the pane, the name stays on one line, and edits map back to design pixels', async () => {
    const manifest = {
      screens: [
        {
          id: 'wide',
          name: 'A very long screen name that would wrap onto a second line',
          path: 'index.html',
          width: 1440,
        },
      ],
    };
    const frameUrl = await newPad([
      { path: 'pad.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
    ]);
    const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    await page.frameLocator('#frame').locator('#t').waitFor();
    const wrap = await page.locator('#wrap').boundingBox();
    expect(Math.round(wrap!.width)).toBeLessThanOrEqual(390);
    expect(await page.locator('#wrap').getAttribute('data-scale')).toBe(String(390 / 1440));
    expect(
      await page.evaluate(() => document.getElementById('stage')!.scrollWidth <= innerWidth),
    ).toBe(true);
    const nameBox = await page.locator('#screenName').boundingBox();
    expect(nameBox!.height).toBeLessThan(48);
    // A desktop screen keeps desktop proportions however tall the stage is, and the box
    // the stage lays out is the box the screen occupies.
    expect(wrap!.height).toBeLessThanOrEqual(wrap!.width + 1);
    const sizer = await page.locator('#sizer').boundingBox();
    expect(sizer).toEqual(wrap);
    // The editor owns zoom: the browser's page zoom is off.
    expect(await page.locator('meta[name="viewport"]').getAttribute('content')).toContain(
      'user-scalable=no',
    );
    await ctx.close();
  });

  // Two real touches, sliding from `from` to `to` (each [x1, x2] at height y).
  const twoFingers = async (
    ctx: import('playwright').BrowserContext,
    page: import('playwright').Page,
    y: number,
    from: [number, number],
    to: [number, number],
  ) => {
    const cdp = await ctx.newCDPSession(page);
    const pts = (a: number, b: number) => [
      { x: a, y, id: 1 },
      { x: b, y, id: 2 },
    ];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(...from) });
    for (let i = 1; i <= 10; i++) {
      const a = from[0] + ((to[0] - from[0]) * i) / 10,
        b = from[1] + ((to[1] - from[1]) * i) / 10;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(a, b) });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };

  for (const mode of ['view', 'edit'] as const) {
    it(`phone, ${mode}: pinching a scaled-down desktop screen zooms the editor's screen, never the page`, async () => {
      const manifest = { screens: [{ id: 'wide', name: 'Wide', path: 'index.html', width: 1440 }] };
      const frameUrl = await newPad([
        { path: 'pad.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
      ]);
      const ctx = await browser.newContext({ ...pw.devices['Pixel 7'] });
      const page = await ctx.newPage();
      await page.goto(frameUrl);
      await page.frameLocator('#frame').locator('#t').waitFor();
      await page.locator(`[data-mode="${mode}"]`).click();
      const scale = async () => Number(await page.locator('#wrap').getAttribute('data-scale'));
      const fit = await scale();
      expect(fit).toBeCloseTo(412 / 1440, 5);
      const box = (await page.locator('#frame').boundingBox())!;
      const y = box.y + box.height / 2;
      await twoFingers(ctx, page, y, [170, 230], [100, 280]);
      expect(await scale()).toBeGreaterThan(fit * 2);
      expect(await scale()).toBeLessThanOrEqual(1);
      expect(await page.evaluate('visualViewport.scale')).toBe(1);
      expect(
        await page.evaluate(() => document.getElementById('stage')!.scrollWidth > innerWidth),
      ).toBe(true);
      await twoFingers(ctx, page, y, [100, 280], [185, 215]);
      expect(await scale()).toBe(fit);
      expect(await page.evaluate('visualViewport.scale')).toBe(1);
      await ctx.close();
    });
  }

  it('a reload puts the document and an inner list back where they were scrolled', async () => {
    const frameUrl = await newPad();
    const padId = frameUrl.split('/api/padx/')[1]!.split('/')[0];
    const design = (title: string) =>
      `<!doctype html><html><head><title>${title}</title></head><body style="margin:0"><h1 id="t">Credit</h1><div id="list" style="height:200px;overflow:auto"><div style="height:2000px">rows</div></div><div style="height:3000px">tall</div></body></html>`;
    const send = async (requestId: string, title: string) => {
      await link.emit({
        type: 'patch.pad.request',
        requestId,
        chatId: 'c1',
        op: 'update',
        padId,
        files: [{ path: 'index.html', base64: Buffer.from(design(title)).toString('base64') }],
      } as WireEvent);
    };
    await send('upd-a', 'A');
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    const f = page.frameLocator('#frame');
    await f.locator('#list').waitFor();
    await f.locator('body').evaluate((b) => {
      b.ownerDocument.scrollingElement!.scrollTop = 500;
      b.ownerDocument.getElementById('list')!.scrollTop = 300;
    });
    await send('upd-b', 'B');
    await expect
      .poll(() => f.locator('title').evaluate((t) => t.textContent), { timeout: 8000 })
      .toBe('B');
    const tops = () =>
      f
        .locator('body')
        .evaluate((b) => [
          b.ownerDocument.scrollingElement!.scrollTop,
          b.ownerDocument.getElementById('list')!.scrollTop,
        ]);
    await expect.poll(tops).toEqual([500, 300]);
    await ctx.close();
  });

  it('shared view: a desktop screen on a phone is scaled to fit and is laid out as the editor lays it out', async () => {
    const frameUrl = await newPad();
    const padId = frameUrl.split('/api/padx/')[1]!.split('/')[0];
    const res = await fetch(`${base}/api/pads/${padId}`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ share: 'public' }),
    });
    expect(res.ok).toBe(true);
    const { share } = (await res.json()) as { share: { url: string } };
    const ctx = await browser.newContext({ ...pw.devices['Pixel 7'] });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${base}${share.url}`);
    await page.frameLocator('#view').locator('#t').waitFor();
    expect(Number(await page.locator('#wrap').getAttribute('data-scale'))).toBeCloseTo(
      412 / 1024,
      5,
    );
    // A design that does not scroll as a page is never taller than it is wide, as in the editor.
    const box = (await page.locator('#wrap').boundingBox())!;
    const stage = await page
      .locator('#wrap')
      .evaluate((w) => w.parentElement!.parentElement!.getBoundingClientRect().height);
    expect(box.height).toBeLessThanOrEqual(box.width + 1);
    expect(box.height).toBeLessThanOrEqual(stage + 1);
    expect(errors).toEqual([]);
    await ctx.close();
  });

  it('zoom: ctrl-wheel and keyboard enlarge the screen past fit, and ctrl+0 returns to fit', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1800, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    await page.frameLocator('#frame').locator('#t').waitFor();
    await page.locator('[data-mode="edit"]').click();
    const scale = async () => Number(await page.locator('#wrap').getAttribute('data-scale'));
    expect(await scale()).toBe(1);
    await page.keyboard.press('Control+=');
    expect(await scale()).toBeCloseTo(1.25, 5);
    await page.mouse.move(600, 400);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -100);
    await page.keyboard.up('Control');
    expect(await scale()).toBeGreaterThan(1.25);
    const box = await page.locator('#wrap').boundingBox();
    expect(box!.width).toBeGreaterThan(1200);
    await page.keyboard.press('Control+0');
    expect(await scale()).toBe(1);
    await ctx.close();
  });

  it('zoomed: two fingers sliding sideways pan the screen and keep the zoom', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({
      viewport: { width: 1200, height: 800 },
      hasTouch: true,
    });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    await page.frameLocator('#frame').locator('#t').waitFor();
    await page.locator('[data-mode="edit"]').click();
    await page.keyboard.press('Control+=');
    await page.keyboard.press('Control+=');
    const scale = async () => Number(await page.locator('#wrap').getAttribute('data-scale'));
    const before = await scale();
    const left = () => page.evaluate(() => document.getElementById('stage')!.scrollLeft);
    const start = await left();
    // Spacing drifts a little while the fingers slide.
    await twoFingers(ctx, page, 400, [500, 700], [395, 610]);
    expect((await left()) - start).toBeGreaterThan(90);
    expect(await scale()).toBe(before);
    await ctx.close();
  });

  it('a tall page scrolls by the wheel delta and its scrollbar is left uncovered by the edit layer', async () => {
    const frameUrl = await newPad();
    // Playwright hides scrollbars by default; a real browser shows one.
    const shown = await pw.chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
    const ctx = await shown.newContext({ viewport: { width: 1800, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    await page.frameLocator('#frame').locator('#t').waitFor();
    await page
      .frameLocator('#frame')
      .locator('body')
      .evaluate((b) => {
        b.style.height = '6000px';
      });
    const root = page.frameLocator('#frame').locator('html');
    await expect.poll(() => root.evaluate((h) => h.scrollHeight)).toBeGreaterThan(5000);
    await page.mouse.move(400, 400);
    await page.mouse.wheel(0, 300);
    await expect.poll(() => root.evaluate((h) => h.scrollTop)).toBe(300);
    // The page's scrollbar, as the browser draws it: macOS Chromium uses overlay
    // scrollbars, which take no width, so there is nothing to leave uncovered.
    const scrollbar = await root.evaluate((h) => window.innerWidth - h.clientWidth);
    const gap = () =>
      page.evaluate(
        () =>
          document.getElementById('frame')!.getBoundingClientRect().right -
          document.getElementById('layer')!.getBoundingClientRect().right,
      );
    await expect.poll(gap).toBeGreaterThanOrEqual(scrollbar);
    if (scrollbar > 0) expect(await gap()).toBeGreaterThan(0);
    await ctx.close();
    await shown.close();
  });

  it('phone: a desktop design lays out at desktop width and is scaled to fit, and the Phone switch reflows it to the phone', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    const design = page.frameLocator('#frame');
    await design.locator('#t').waitFor();
    const layoutWidth = () => design.locator('html').evaluate((h) => h.clientWidth);
    expect(await layoutWidth()).toBe(1024);
    expect(await page.locator('#wrap').getAttribute('data-scale')).toBe(String(390 / 1024));
    expect(await page.locator('#stage').evaluate((s) => s.scrollWidth <= s.clientWidth)).toBe(true);
    await page.locator('[data-device="phone"]').tap();
    await expect.poll(layoutWidth).toBe(390);
    expect(await page.locator('#wrap').getAttribute('data-scale')).toBe('1');
    await ctx.close();
  });

  it('phone: the screen bar has a + that adds a screen', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    await page.frameLocator('#frame').locator('#t').waitFor();
    await page.locator('#addScreenBar').tap();
    await expect.poll(() => page.locator('#screenName').textContent()).toBe('Screen 3');
    await ctx.close();
  });

  it('desktop: select + delete, retype, note; undo; every device sees the same pending changes; Send delivers', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await actAsPadSurface(page, bearer);
    await page.goto(frameUrl);
    const design = page.frameLocator('#frame');
    await design.locator('#t').waitFor();
    // The screen list is there for a two-screen pad.
    await expect.poll(() => page.locator('#screens button:not(.add-screen)').count()).toBe(2);

    // Select tool: click the heading, delete it.
    const box = (await design.locator('#t').boundingBox())!;
    await page.mouse.click(box.x + 20, box.y + box.height / 2);
    await page.keyboard.press('Delete');
    await expect.poll(async () => (await pending(frameUrl)).map((c) => c.kind)).toEqual(['delete']);
    await expect.poll(() => page.locator('#count').textContent()).toBe('1');

    // Note tool: tap anywhere and type.
    await page.keyboard.press('n');
    const pbox = (await design.locator('#p').boundingBox())!;
    await page.mouse.click(pbox.x + 40, pbox.y + 5);
    await page.keyboard.type('Make this bigger');
    await page.keyboard.press('Enter');
    await expect
      .poll(async () => (await pending(frameUrl)).map((c) => c.kind))
      .toEqual(['delete', 'note']);

    // A second browser on the same Pad sees both, without any reload of ours.
    const other = await (
      await browser.newContext({ viewport: { width: 1280, height: 800 } })
    ).newPage();
    await other.goto(frameUrl);
    await expect.poll(() => other.locator('#count').textContent()).toBe('2');

    // Undo from the changes list.
    await page.locator('#pending li:last-child button').click();
    await expect.poll(async () => (await pending(frameUrl)).length).toBe(1);

    // Send: the batch lands in the owning chat with a picture for the change.
    await page.locator('#send').click();
    await expect
      .poll(() => page.locator('#history .waiting').textContent(), { timeout: 30_000 })
      .toBe('Waiting for the chat');
    const input = link.sent.filter((s) => s.event.type === 'chat.input').at(-1)!.event as Extract<
      WireEvent,
      { type: 'chat.input' }
    >;
    expect(input.chatId).toBe('c1');
    expect(input.message).toContain('Deleted h1#t "Credit"');
    expect(input.message).toMatch(/picture: http:\/\/127\.0\.0\.1:\d+\/api\/padx\/.+\.png/);
    await ctx.close();
    await other.context().close();
  }, 90_000);

  it('phone: a touch context drives the same editor, with the ‹ › screen bar', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ ...pw.devices['Pixel 7'] });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    await page.frameLocator('#frame').locator('#t').waitFor();
    await expect.poll(() => page.locator('#screenBar').isVisible()).toBe(true);
    await expect.poll(() => page.locator('#screenName').textContent()).toBe('Home');
    await page.locator('#nextScreen').tap();
    await expect.poll(() => page.locator('#screenName').textContent()).toBe('Other');
    // The new-screen dot is for screens not yet visited.
    await expect.poll(() => page.locator('#screens button.on').count(), { timeout: 5000 }).toBe(1);
    await ctx.close();
  }, 60_000);

  it('View mode lets the design behave as itself; Edit puts the tools over it', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    await page.frameLocator('#frame').locator('#t').waitFor();
    await page.locator('[data-mode=view]').click();
    await expect.poll(() => page.locator('#editTools').isVisible()).toBe(false);
    await page.locator('[data-mode=edit]').click();
    await expect.poll(() => page.locator('#editTools').isVisible()).toBe(true);
    await ctx.close();
  }, 30_000);

  it('a note box has a mic: it asks the host page to record, keeps focus, and drops the words in', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    const design = page.frameLocator('#frame');
    await design.locator('#p').waitFor();
    // Standalone, the editor is its own parent, so it hears what it asks for.
    await page.evaluate(() => {
      const got: string[] = [];
      window.addEventListener('message', (e) => {
        if (e.data?.type === 'pad:dictate') got.push(e.data.action);
      });
      (window as unknown as { __got: string[] }).__got = got;
    });
    await page.keyboard.press('n');
    const pbox = (await design.locator('#p').boundingBox())!;
    await page.mouse.click(pbox.x + 40, pbox.y + 5);
    await page.keyboard.type('Bigger');
    await page.locator('.note.draft .mic').click();
    await expect.poll(() => page.locator('.note.draft .mic.rec').count()).toBe(1);
    // The box is still open and focused: the click did not blur (and so end) the note.
    expect(await page.locator('.note.draft textarea').count()).toBe(1);
    await page.evaluate(() =>
      window.postMessage({ type: 'pad:dictation', status: 'done', text: 'and bolder' }, '*'),
    );
    await expect
      .poll(() => page.locator('.note.draft textarea').inputValue())
      .toBe('Bigger and bolder');
    expect(await page.evaluate(() => (window as unknown as { __got: string[] }).__got)).toEqual([
      'start',
    ]);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await pending(frameUrl)).map((c) => c.kind)).toEqual(['note']);
    await ctx.close();
  });

  it('a note box dictating reports whether it is inside the frame’s view, so the pop-up can stand in when it is not', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    const design = page.frameLocator('#frame');
    await design.locator('#p').waitFor();
    await page.evaluate(() => {
      const got: boolean[] = [];
      window.addEventListener('message', (e) => {
        if (e.data?.type === 'pad:dictate-visible') got.push(e.data.visible);
      });
      (window as unknown as { __seen: boolean[] }).__seen = got;
    });
    await page.keyboard.press('n');
    const pbox = (await design.locator('#p').boundingBox())!;
    await page.mouse.click(pbox.x + 40, pbox.y + 5);
    await page.keyboard.type('Bigger');
    await page.locator('.note.draft .mic').click();
    // It says it is on screen as soon as it starts.
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __seen: boolean[] }).__seen))
      .toEqual([true]);
    // Scrolled out of the frame's view, it says so.
    await page.locator('.note.draft').evaluate((el) => {
      (el as HTMLElement).style.transform = 'translateY(5000px)';
    });
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __seen: boolean[] }).__seen))
      .toEqual([true, false]);
    await ctx.close();
  }, 30_000);

  it('a note ended while its dictation is still in flight waits for the words, then saves them', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    const design = page.frameLocator('#frame');
    await design.locator('#p').waitFor();
    await page.evaluate(() => {
      const got: string[] = [];
      window.addEventListener('message', (e) => {
        if (e.data?.type === 'pad:dictate') got.push(e.data.action);
      });
      (window as unknown as { __got: string[] }).__got = got;
    });
    await page.keyboard.press('n');
    const pbox = (await design.locator('#p').boundingBox())!;
    await page.mouse.click(pbox.x + 40, pbox.y + 5);
    await page.keyboard.type('Bigger');
    await page.locator('.note.draft .mic').click();
    await expect.poll(() => page.locator('.note.draft .mic.rec').count()).toBe(1);
    // Enter while still recording: the old code cancelled the recording and
    // saved "Bigger", and the words dictated were gone.
    await page.keyboard.press('Enter');
    await expect.poll(() => page.locator('.note.draft .mic.busy').count()).toBe(1);
    expect(await page.locator('.note.draft textarea').count()).toBe(1);
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __got: string[] }).__got))
      .toEqual(['start', 'stop']);
    expect(await pending(frameUrl)).toEqual([]);
    await page.evaluate(() =>
      window.postMessage({ type: 'pad:dictation', status: 'done', text: 'and bolder' }, '*'),
    );
    await expect.poll(async () => (await pending(frameUrl)).map((c) => c.kind)).toEqual(['note']);
    expect(((await pending(frameUrl))[0] as { text?: string }).text).toBe('Bigger and bolder');
    await ctx.close();
  });

  it('a failed dictation still saves what was typed, and says it failed', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    const design = page.frameLocator('#frame');
    await design.locator('#p').waitFor();
    await page.keyboard.press('n');
    const pbox = (await design.locator('#p').boundingBox())!;
    await page.mouse.click(pbox.x + 40, pbox.y + 5);
    await page.keyboard.type('Bigger');
    await page.locator('.note.draft .mic').click();
    await page.keyboard.press('Enter');
    await page.evaluate(() =>
      window.postMessage({ type: 'pad:dictation', status: 'error', message: 'quota' }, '*'),
    );
    await expect.poll(async () => (await pending(frameUrl)).map((c) => c.kind)).toEqual(['note']);
    await expect.poll(() => page.locator('#toast').innerText()).toContain('quota');
    await ctx.close();
  });

  it('words that arrive with no box waiting for them go in the message bar instead of vanishing', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    await page.frameLocator('#frame').locator('#p').waitFor();
    await page.locator('#panelClose').click();
    await page.evaluate(() =>
      window.postMessage({ type: 'pad:dictation', status: 'done', text: 'move the logo' }, '*'),
    );
    // The bar closes with the panel here, so it opens to show them.
    await expect.poll(() => page.locator('#message').isVisible()).toBe(true);
    expect(await page.locator('#message').inputValue()).toBe('move the logo');
    await ctx.close();
  });

  it('the app’s dictate chord never reaches the frame’s own shortcuts (⌘D duplicates here)', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    const design = page.frameLocator('#frame');
    await design.locator('#b').waitFor();
    const bbox = (await design.locator('#b').boundingBox())!;
    await page.mouse.click(bbox.x + 10, bbox.y + 10);
    // The app has the dictate chord on ⌘D (a rebinding): the frame must leave it alone.
    await page.evaluate(() =>
      window.postMessage({ type: 'pad:chord', alt: false, shift: false, code: 'KeyD' }, '*'),
    );
    await page.keyboard.press('Meta+d');
    await page.waitForTimeout(400);
    expect(await pending(frameUrl)).toEqual([]);
    await ctx.close();
  });

  it('View mode: a note over the design does not block clicks on what is underneath', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    const design = page.frameLocator('#frame');
    await design.locator('#b').waitFor();
    await page.keyboard.press('n');
    const bbox = (await design.locator('#b').boundingBox())!;
    await page.mouse.click(bbox.x + 5, bbox.y + 5);
    await page.keyboard.type('Over the button');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await pending(frameUrl)).map((c) => c.kind)).toEqual(['note']);
    await page.locator('[data-mode=view]').click();
    await design
      .locator('#b')
      .evaluate((b) => b.addEventListener('click', () => b.setAttribute('data-hit', '1')));
    // The note's pin sits over the button, inside the design's frame: pointer events at that
    // spot must fall through to the design, and the editor's own layer must be out of the way.
    await design.locator('.note').waitFor();
    const under = await design.locator('pad-marks').evaluate((marks) => {
      const n = marks.shadowRoot!.querySelector('.note')!.getBoundingClientRect();
      return document.elementFromPoint(n.x + 4, n.y + 4)?.id ?? '';
    });
    expect(under).toBe('b');
    const pin = (await design.locator('.note').boundingBox())!;
    await page.mouse.click(pin.x + 4, pin.y + 4);
    await expect.poll(() => design.locator('#b').getAttribute('data-hit')).toBe('1');
    await ctx.close();
  }, 30_000);

  it('notes come back where they were when the frame reloads, each positioned by its own anchor', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    const design = page.frameLocator('#frame');
    await design.locator('#b').waitFor();
    const addNote = async (sel: string, text: string) => {
      await page.keyboard.press('n');
      const bb = (await design.locator(sel).boundingBox())!;
      await page.mouse.click(bb.x + 5, bb.y + 5);
      await page.keyboard.type(text);
      await page.keyboard.press('Enter');
    };
    await addNote('#t', 'first');
    await addNote('#b', 'second');
    await expect.poll(async () => (await pending(frameUrl)).length).toBe(2);
    const pos = () =>
      design.locator('.note').evaluateAll((notes) =>
        notes.map((n) => {
          const r = n.getBoundingClientRect();
          return `${n.querySelector('.body')!.textContent}:${Math.round(r.x)},${Math.round(r.y)}:${getComputedStyle(n).display}`;
        }),
      );
    await expect.poll(async () => (await pos()).length).toBe(2);
    const before = await pos();
    const other = await (
      await browser.newContext({ viewport: { width: 1280, height: 800 } })
    ).newPage();
    await other.goto(frameUrl);
    await other.frameLocator('#frame').locator('#p').waitFor();
    const pb = (await other.frameLocator('#frame').locator('#p').boundingBox())!;
    await other.mouse.click(pb.x + 5, pb.y + 5);
    await other.keyboard.press('n');
    await other.mouse.click(pb.x + 5, pb.y + 5);
    await other.keyboard.type('third');
    await other.keyboard.press('Enter');
    await expect.poll(async () => (await pending(frameUrl)).length).toBe(3);
    await expect.poll(async () => (await pos()).length, { timeout: 8000 }).toBe(3);
    expect((await pos()).slice(0, 2)).toEqual(before);
    await ctx.close();
  }, 30_000);

  it('a note whose anchor is gone stays visible, marked as lost', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    const design = page.frameLocator('#frame');
    await design.locator('#b').waitFor();
    await page.keyboard.press('n');
    const bb = (await design.locator('#b').boundingBox())!;
    await page.mouse.click(bb.x + 5, bb.y + 5);
    await page.keyboard.type('orphan me');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await pending(frameUrl)).length).toBe(1);
    await design.locator('#b').evaluate((b) => b.remove());
    await expect.poll(() => design.locator('.note.lost').count()).toBe(1);
    expect(await design.locator('.note.lost').isVisible()).toBe(true);
    await ctx.close();
  }, 30_000);

  it('notes of a screen are not drawn over the previous screen while the new one loads', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    const design = page.frameLocator('#frame');
    await design.locator('#b').waitFor();
    await page.keyboard.press('n');
    const bb = (await design.locator('#b').boundingBox())!;
    await page.mouse.click(bb.x + 5, bb.y + 5);
    await page.keyboard.type('on home');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await pending(frameUrl)).length).toBe(1);
    let drawnOnOther = 0;
    await page.exposeFunction('noteDrawn', () => drawnOnOther++);
    await page.locator('#screens button:not(.add-screen)').nth(1).click();
    await expect.poll(() => design.locator('title').evaluate((t) => t.textContent)).toBe('Other');
    await expect.poll(() => design.locator('.note').count()).toBe(0);
    // Back to the first screen: the document being left must never be handed its note.
    await design.locator('pad-marks').evaluate((marks) => {
      new MutationObserver(() => {
        if (marks.shadowRoot!.querySelector('.note'))
          (window as unknown as { noteDrawn: () => void }).noteDrawn();
      }).observe(marks.shadowRoot!, { subtree: true, childList: true });
    });
    await page.locator('#screens button:not(.add-screen)').nth(0).click();
    await expect.poll(() => design.locator('.note').count()).toBe(1);
    expect(drawnOnOther).toBe(0);
    await ctx.close();
  }, 30_000);

  it('desktop and phone: shape tools draw a rectangle, ellipse, line and arrow as shape strokes', async () => {
    const frameUrl = await newPad();
    for (const opts of [{ viewport: { width: 1280, height: 800 } }, { ...pw.devices['Pixel 7'] }]) {
      const ctx = await browser.newContext(opts);
      const page = await ctx.newPage();
      await page.goto(frameUrl);
      await page.frameLocator('#frame').locator('#t').waitFor();
      // Drag clear of the desktop screen list; wait for the screen to be matched.
      await expect
        .poll(() => page.locator('#screens button.on, #screenName').count())
        .toBeGreaterThan(0);
      const before = (await pending(frameUrl)).length;
      const shapes = ['rectangle', 'ellipse', 'line', 'arrow'];
      for (let i = 0; i < shapes.length; i++) {
        await page.locator(`[data-tool=${shapes[i]}]`).click();
        const y = 150 + i * 50;
        await page.mouse.move(250, y);
        await page.mouse.down();
        await page.mouse.move(340, y + 30, { steps: 6 });
        await page.mouse.up();
      }
      await expect
        .poll(async () => (await pending(frameUrl)).length - before, { timeout: 8000 })
        .toBe(4);
      const res = await fetch(`${frameUrl}api`);
      const all = (
        (await res.json()) as { changes: { kind: string; shape?: string; points: number[][] }[] }
      ).changes;
      const drawn = all.slice(before);
      expect(drawn.map((c) => c.kind)).toEqual(['draw', 'draw', 'draw', 'draw']);
      expect(drawn.map((c) => c.shape)).toEqual(['rectangle', 'ellipse', 'line', 'arrow']);
      expect(drawn[0]!.points).toHaveLength(5);
      expect(drawn[1]!.points.length).toBeGreaterThan(20);
      expect(drawn[2]!.points).toHaveLength(2);
      expect(drawn[3]!.points.length).toBeGreaterThan(2);
      await ctx.close();
    }
  }, 60_000);
  it('the Changes panel is not rebuilt by the background poll when nothing changed', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await actAsPadSurface(page, bearer);
    await page.goto(frameUrl);
    const design = page.frameLocator('#frame');
    await design.locator('#p').waitFor();
    await page.keyboard.press('n');
    const pbox = (await design.locator('#p').boundingBox())!;
    await page.mouse.click(pbox.x + 40, pbox.y + 5);
    await page.keyboard.type('Stay put');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.locator('#pending li:not(.screen-head)').count()).toBe(1);
    await page.locator('#send').click();
    // The batch has landed (while it is on its way the row reads "Not sent yet", and is redrawn when it lands).
    await expect
      .poll(() => page.locator('#history li .waiting').textContent(), { timeout: 30_000 })
      .toBe('Waiting for the chat');
    await page.evaluate(() => {
      (document.querySelector('#history li') as unknown as { mark: number }).mark = 1;
    });
    // Several 1.5s polls go by with no change from anywhere.
    await page.waitForTimeout(5000);
    const kept = await page.evaluate(
      () => (document.querySelector('#history li') as unknown as { mark?: number }).mark,
    );
    expect(kept).toBe(1);
    await ctx.close();
  }, 90_000);
  it('the screen list is not rebuilt by the background poll, so a click is never lost to a rebuild', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    await page.frameLocator('#frame').locator('#p').waitFor();
    await page.evaluate(() => {
      (document.querySelector('#screens button[data-screen]') as unknown as { mark: number }).mark =
        1;
    });
    await page.waitForTimeout(5000);
    const kept = await page.evaluate(
      () =>
        (document.querySelector('#screens button[data-screen]') as unknown as { mark?: number })
          .mark,
    );
    expect(kept).toBe(1);
    // A press held across a poll still completes as a click on the same button.
    const other = page.locator('#screens button:not(.add-screen)').nth(1);
    const box = (await other.boundingBox())!;
    await page.mouse.move(box.x + 10, box.y + 10);
    await page.mouse.down();
    await page.waitForTimeout(1800);
    await page.mouse.up();
    await expect.poll(() => page.locator('#screens button.on').textContent()).toContain('Other');
    await ctx.close();
  }, 90_000);
  it('desktop: dragging the grip resizes the screens list and the width is remembered', async () => {
    const frameUrl = await newPad();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(frameUrl);
    await page.locator('#screens').waitFor();
    const width = async () => Math.round((await page.locator('#screens').boundingBox())!.width);
    expect(await width()).toBe(190);
    const g = (await page.locator('#screensGrip').boundingBox())!;
    await page.mouse.move(g.x + g.width / 2, g.y + 200);
    await page.mouse.down();
    await page.mouse.move(g.x + g.width / 2 + 90, g.y + 200, { steps: 5 });
    await page.mouse.up();
    expect(await width()).toBe(280);
    await page.mouse.move(g.x + 90, g.y + 200);
    await page.mouse.down();
    await page.mouse.move(5, g.y + 200, { steps: 5 });
    await page.mouse.up();
    expect(await width()).toBe(120);
    await page.reload();
    await page.locator('#screens').waitFor();
    expect(await width()).toBe(120);
    await ctx.close();
  });
});
