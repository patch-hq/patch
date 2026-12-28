// Pads — a tall screen scrolls (wheel, touch) and a wide table swipes sideways in View and Edit
// mode, and a link in a screen opens outside the Pad's frame instead of replacing the screen.

// Names the browser gives the functions Playwright runs in the page.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare const location: any;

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

const tall = (extra = '') =>
  `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>T</title></head><body style="margin:0;font:16px system-ui;overflow:hidden"><h1>Top</h1><a id="lnk" href="https://example.com/ref">Reference</a> <a id="blank" target="_self" href="https://example.org/two">Two</a><form id="f" action="https://example.net/search" method="get"><button id="go">Go</button></form><button id="jsnav" onclick="location.href='https://example.com/js'">js</button><button id="jsopen" onclick="window.open('https://example.com/open')">open</button><div style="height:3000px">tall</div><a id="hash" href="#end">end</a><div id="end">end</div>${extra}</body></html>`;

const cells = (tag: string) =>
  Array.from({ length: 12 }, (_, i) => `<${tag} style="min-width:140px">Col ${i}</${tag}>`).join(
    '',
  );
const table = `<table id="tbl" border="1"><tr>${cells('th')}</tr><tr>${cells('td')}</tr></table>`;
const page = (body: string) =>
  `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>T</title></head><body style="margin:0;font:16px system-ui">${body}</body></html>`;

describe('pad: a tall screen scrolls, a wide table swipes, and links leave the frame', () => {
  let dir: string;
  let browser: Browser;
  let built: Awaited<ReturnType<typeof buildAll>>;
  let link: InProcessHostLink;
  let base: string;
  let bearer: string;
  let pw: typeof import('playwright');

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-pad-links-'));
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
  });

  let n = 0;
  const newPad = async (html: string, width?: number): Promise<string> => {
    const requestId = `tall-${++n}`;
    const files = [{ path: 'index.html', base64: Buffer.from(html).toString('base64') }];
    if (width)
      files.push({
        path: 'pad.json',
        base64: Buffer.from(
          JSON.stringify({ screens: [{ name: 'Tall', path: 'index.html', width }] }),
        ).toString('base64'),
      });
    await link.emit({
      type: 'patch.pad.request',
      requestId,
      chatId: 'c1',
      op: 'create',
      name: `Tall ${n}`,
      files,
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

  const open = async (ctxOpts: object, mode: 'view' | 'edit', width?: number, html = tall()) => {
    const frameUrl = await newPad(html, width);
    const ctx = await browser.newContext(ctxOpts);
    const p = await ctx.newPage();
    await p.goto(frameUrl);
    const design = p.frameLocator('#frame');
    await design.locator('#lnk').waitFor();
    await p.locator(`[data-mode="${mode}"]`).click();
    const scrollY = () =>
      design.locator('body').evaluate((b) => b.ownerDocument.scrollingElement!.scrollTop);
    return { ctx, p, design, scrollY, frameUrl };
  };

  for (const mode of ['view', 'edit'] as const) {
    for (const width of [undefined, 1280]) {
      it(`${mode}${width ? ' (fixed-width screen)' : ''}: the mouse wheel scrolls a tall screen`, async () => {
        const { ctx, p, scrollY } = await open(
          { viewport: { width: 900, height: 600 } },
          mode,
          width,
        );
        const box = (await p.locator('#frame').boundingBox())!;
        await p.mouse.move(box.x + box.width / 2, box.y + 200);
        await p.mouse.wheel(0, 400);
        await expect.poll(scrollY, { timeout: 8000 }).toBeGreaterThan(100);
        await ctx.close();
      });
    }
    it(`${mode}: a touch swipe scrolls a tall screen`, async () => {
      const { ctx, p, scrollY } = await open({ ...pw.devices['Pixel 7'] }, mode);
      const cdp = await ctx.newCDPSession(p);
      const box = (await p.locator('#frame').boundingBox())!;
      const x = box.x + box.width / 2,
        y0 = box.y + box.height * 0.8,
        y1 = box.y + box.height * 0.2;
      // A synthesized scroll gesture is dropped on a busy runner; real touch events are not,
      // and the swipe repeats until the screen moves.
      await expect
        .poll(
          async () => {
            await cdp.send('Input.dispatchTouchEvent', {
              type: 'touchStart',
              touchPoints: [{ x, y: y0 }],
            });
            for (let y = y0; y >= y1; y -= 10) {
              await cdp.send('Input.dispatchTouchEvent', {
                type: 'touchMove',
                touchPoints: [{ x, y }],
              });
            }
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            return scrollY();
          },
          { timeout: 15000, intervals: [250] },
        )
        .toBeGreaterThan(50);
      await ctx.close();
    });
  }

  const gestures: [string, string, string][] = [
    ['a link', '#lnk', 'https://example.com/ref'],
    ['a link whose target is _self', '#blank', 'https://example.org/two'],
    ['a form submit', '#go', 'https://example.net/search?'],
    ['window.open', '#jsopen', 'https://example.com/open'],
  ];
  for (const [name, sel, url] of gestures) {
    it(`view: ${name} opens a new window and the screen stays`, async () => {
      const { ctx, p, design, frameUrl } = await open(
        { viewport: { width: 900, height: 600 } },
        'view',
      );
      const popup = p.waitForEvent('popup', { timeout: 5000 });
      await design.locator(sel).click({ noWaitAfter: true });
      expect((await popup).url()).toBe(url);
      expect(p.url()).toBe(frameUrl);
      expect(await design.locator('#lnk').count()).toBe(1);
      await ctx.close();
    });
  }

  it('view: a script setting location is refused, says so, and the screen is put back', async () => {
    const { ctx, p, design, frameUrl } = await open(
      { viewport: { width: 900, height: 600 } },
      'view',
    );
    await design.locator('#jsnav').click({ noWaitAfter: true });
    await expect
      .poll(() => p.locator('#toast').textContent())
      .toContain('tried to go to https://example.com');
    await design.locator('#lnk').waitFor();
    expect(p.url()).toBe(frameUrl);
    expect(p.context().pages()).toHaveLength(1);
    await ctx.close();
  });

  it('edit: the layer owns the pointer, so a link tap leaves the screen where it was', async () => {
    const { ctx, p, design, frameUrl } = await open(
      { viewport: { width: 900, height: 600 } },
      'edit',
    );
    const box = (await design.locator('#lnk').boundingBox())!;
    await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await p.waitForTimeout(300);
    expect(p.url()).toBe(frameUrl);
    expect(await design.locator('#lnk').count()).toBe(1);
    expect(p.context().pages()).toHaveLength(1);
    await ctx.close();
  });

  it('a link to a place within the screen scrolls it and does not open a window', async () => {
    const { ctx, p, design, scrollY } = await open(
      { viewport: { width: 900, height: 600 } },
      'view',
    );
    let opened = 0;
    p.on('popup', () => opened++);
    await design.locator('#hash').click();
    await expect.poll(scrollY, { timeout: 8000 }).toBeGreaterThan(100);
    expect(opened).toBe(0);
    await ctx.close();
  });

  it('switching screens still works after a link was blocked', async () => {
    const { ctx, p, design } = await open({ viewport: { width: 900, height: 600 } }, 'view');
    const popup = p.waitForEvent('popup', { timeout: 5000 });
    await design.locator('#lnk').click({ noWaitAfter: true });
    await popup;
    await p.locator('#screens button:not(.add-screen)').first().click();
    await design.locator('body').evaluate(() => location.reload());
    await design.locator('#lnk').waitFor();
    await ctx.close();
  });

  const variants: [string, string][] = [
    ['bare table in the page', page(`<h1>Plan</h1>${table}`)],
    [
      'table in an overflow-x:auto wrapper',
      page(`<h1>Plan</h1><div id="w" style="overflow-x:auto">${table}</div>`),
    ],
    [
      'table in a padded card',
      page(
        `<div style="padding:16px"><div style="border:1px solid #ccc;border-radius:8px;overflow:hidden">${table}</div></div>`,
      ),
    ],
  ];

  for (const mode of ['view', 'edit'] as const) {
    for (const [name, html] of variants) {
      it(`${mode}: ${name} can be swiped sideways`, async () => {
        const frameUrl = await newPad(html);
        const ctx = await browser.newContext({ ...pw.devices['Pixel 7'] });
        const p = await ctx.newPage();
        await p.goto(frameUrl);
        const design = p.frameLocator('#frame');
        await design.locator('#tbl').waitFor();
        if (mode === 'edit') await p.locator('[data-mode="edit"]').click();
        const scrollX = () =>
          design
            .locator('body')
            .evaluate((b) =>
              Math.max(
                b.ownerDocument.scrollingElement!.scrollLeft,
                ...Array.from(b.ownerDocument.querySelectorAll('*')).map((e) => e.scrollLeft),
              ),
            );
        const box = (await design.locator('#tbl').boundingBox())!;
        const y = box.y + box.height / 2;
        const cdp = await ctx.newCDPSession(p);
        await cdp.send('Input.synthesizeScrollGesture', {
          x: 300,
          y,
          xDistance: -200,
          yDistance: 0,
          gestureSourceType: 'touch',
        });
        await expect.poll(scrollX).toBeGreaterThan(50);
        await ctx.close();
      });
    }
  }
});
