// Pads — the design is untrusted (spec/14 § Pads, Access). In a REAL browser: a design's
// script runs in an opaque origin and reaches nothing of Patch's; the editor takes messages
// only from its own frame, only of the shapes it lists; and nothing the frame says can Send,
// to the editor or to the server.
// The browser that draws pictures and thumbnails reaches the Pad's own files and nothing else.

// Names the browser gives the functions Playwright runs in the page.
/* eslint-disable @typescript-eslint/no-explicit-any */
declare const window: any, document: any, parent: any;
/* eslint-enable @typescript-eslint/no-explicit-any */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import type { Browser, Page } from 'playwright';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { CONTENT_CSP, type WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { DrawingQueue, renderThumbnails } from '../src/pads/pictures.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { padWriteUrl } from './helpers/pad-write-url.js';
import { actAsPadSurface } from './helpers/pad-surface.js';

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '../src/pads/public');
const b64 = (s: string): string => Buffer.from(s).toString('base64');

// A design that tries everything the old same-origin frame could do, and writes down what it got.
const PROBE = `<!doctype html><html><head><title>Probe</title></head><body style="margin:0">
<h1 id="t" style="margin:40px">Credit</h1>
<script>
(async () => {
  const tryIt = (f) => { try { return String(f()); } catch (e) { return 'threw'; } };
  // Loaded a second time in a frame that is not the editor's, it forges a change.
  if (location.search === '?forge')
    parent.postMessage({ type: 'padframe:change', change: { kind: 'delete', target: { selector: '#t', label: 'h1', context: '' } } }, '*');
  const out = {
    origin: self.origin,
    credential: tryIt(() => localStorage.getItem('patch.credential.v1')),
    parentDocument: tryIt(() => parent.document.title),
    parentStorage: tryIt(() => parent.localStorage.getItem('patch.credential.v1')),
    topLocation: tryIt(() => top.location.href),
    frameElement: tryIt(() => frameElement),
    api: await fetch('/api/pads').then((r) => 'answered ' + r.status, () => 'refused'),
    editorApi: await fetch('../api').then((r) => 'answered ' + r.status, () => 'refused'),
    ownFile: await fetch('data.json').then((r) => r.text(), () => 'refused'),
  };
  // Writes it cannot read the answer to: the server must refuse them, not merely hide the reply.
  await fetch('../api/screens', { method: 'POST', mode: 'no-cors' }).catch(() => {});
  await fetch('/api/pads/' + location.pathname.split('/')[3] + '/send', { method: 'POST', mode: 'no-cors' }).catch(() => {});
  document.body.setAttribute('data-probe', JSON.stringify(out));
})();
</script></body></html>`;

describe('a pad design is sandboxed', () => {
  let dir: string;
  let browser: Browser;
  let built: Awaited<ReturnType<typeof buildAll>>;
  let link: InProcessHostLink;
  let base: string;
  let bearer: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-pad-sandbox-'));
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
  const newPad = async (html: string): Promise<string> => {
    const requestId = `sandbox-${++n}`;
    await link.emit({
      type: 'patch.pad.request',
      requestId,
      chatId: 'c1',
      op: 'create',
      name: `Sandbox ${n}`,
      files: [
        { path: 'index.html', base64: b64(html) },
        { path: 'data.json', base64: b64('{"mine":true}') },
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
  const state = async (
    frameUrl: string,
  ): Promise<{ changes: { kind: string }[]; batches: unknown[]; screens: { id: string }[] }> =>
    (await (await fetch(`${frameUrl}api`)).json()) as {
      changes: { kind: string }[];
      batches: unknown[];
      screens: { id: string }[];
    };
  const open = async (html: string): Promise<{ page: Page; frameUrl: string }> => {
    const frameUrl = await newPad(html);
    const page = await (
      await browser.newContext({ viewport: { width: 1280, height: 800 } })
    ).newPage();
    await actAsPadSurface(page, bearer);
    await page.goto(frameUrl);
    await page.frameLocator('#frame').locator('#t').waitFor();
    return { page, frameUrl };
  };
  /** Post a message to the editor from inside the design, as its own script could. */
  const fromFrame = (page: Page, message: unknown): Promise<void> =>
    page
      .frameLocator('#frame')
      .locator('body')
      .evaluate((_b, m) => parent.postMessage(m, '*'), message);
  const TARGET = { selector: '#t', label: 'h1 "Credit"', context: '' };
  const settle = (page: Page): Promise<void> => page.waitForTimeout(600);

  it('a design’s frame opens no window itself, and only a Pad’s own files are sandboxed by header', async () => {
    for (const file of ['editor.html', 'shared.html']) {
      const m = /<iframe[^>]*\ssandbox="([^"]*)"/.exec(readFileSync(join(PUBLIC, file), 'utf8'));
      expect(m?.[1], file).toBe('allow-scripts');
    }
    const frameUrl = await newPad(PROBE);
    const design = await fetch(`${frameUrl}f/index.html`);
    expect(design.headers.get('content-security-policy')).toBe(CONTENT_CSP);
    expect(design.headers.get('access-control-allow-origin')).toBe('*');
    expect(design.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await design.text()).toContain('padframe:');
    const data = await fetch(`${frameUrl}f/data.json`);
    expect(data.headers.get('content-security-policy')).toBe(CONTENT_CSP);
    // Patch's own editor runs in the app's origin, and may frame nothing but this server.
    const editor = await fetch(frameUrl);
    expect(editor.headers.get('content-security-policy')).toBe(
      "default-src 'self';style-src 'self' 'unsafe-inline';object-src 'none';base-uri 'none';form-action 'none';frame-ancestors 'self' patch:",
    );
    // The design it frames is not told the editor's address.
    expect(editor.headers.get('referrer-policy')).toBe('no-referrer');
    // Nothing of the editor's is reachable through a Pad's files, and no other file by its name.
    expect((await fetch(`${frameUrl}f/editor.js`)).status).toBe(404);
    expect((await fetch(`${frameUrl}pad-frame.js`)).status).toBe(404);
    expect((await fetch(`${frameUrl}annotate.js`)).status).toBe(404);
  });

  it('a design’s script has an opaque origin and gets nothing of Patch’s', async () => {
    const frameUrl = await newPad(PROBE);
    const before = await state(frameUrl);
    const page = await (await browser.newContext()).newPage();
    // What the old same-origin frame could read: the app's credential, in the editor's origin.
    await page.goto(frameUrl);
    await page.evaluate(() => localStorage.setItem('patch.credential.v1', 'SECRET'));
    await page.reload();
    const body = page.frameLocator('#frame').locator('body[data-probe]');
    await body.waitFor();
    const probe = JSON.parse((await body.getAttribute('data-probe'))!) as Record<string, string>;
    expect(probe).toEqual({
      origin: 'null',
      credential: 'null',
      parentDocument: 'threw',
      parentStorage: 'threw',
      topLocation: 'threw',
      frameElement: 'null',
      api: 'refused',
      editorApi: 'refused',
      ownFile: '{"mine":true}',
    });
    expect(JSON.stringify(probe)).not.toContain('SECRET');
    const after = await state(frameUrl);
    expect(after.screens.map((x) => x.id)).toEqual(before.screens.map((x) => x.id));
    expect(after.batches).toEqual([]);
    await page.context().close();
  });

  it('a message from a window that is not the frame is ignored; the same one from the frame is a change', async () => {
    const { page, frameUrl } = await open(PROBE);
    const forged = { type: 'padframe:change', change: { kind: 'delete', target: TARGET } };
    await page.evaluate((m) => {
      window.postMessage(m, '*');
      const other = document.createElement('iframe');
      other.id = 'other';
      other.style.cssText = 'position:fixed;left:0;bottom:0;width:40px;height:40px';
      other.src = 'f/index.html?forge';
      document.body.appendChild(other);
    }, forged);
    await page.frameLocator('#other').locator('body[data-probe]').waitFor();
    await settle(page);
    expect((await state(frameUrl)).changes).toEqual([]);
    await fromFrame(page, forged);
    await expect
      .poll(async () => (await state(frameUrl)).changes.map((c) => c.kind))
      .toEqual(['delete']);
    await page.context().close();
  });

  it('a frame message of an unknown type or a bad shape is dropped', async () => {
    const { page, frameUrl } = await open(PROBE);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const bad: unknown[] = [
      { type: 'padframe:nonsense' },
      { type: 'change', change: { kind: 'delete', target: TARGET } },
      { type: 'padframe:change' },
      {
        type: 'padframe:change',
        change: { kind: 'note', target: TARGET, text: 'x', offset: { x: 1, y: 1 } },
      },
      { type: 'padframe:change', change: { kind: 'add', target: TARGET, text: 'x' } },
      { type: 'padframe:change', change: { kind: 'constructor', target: TARGET } },
      {
        type: 'padframe:change',
        change: { kind: 'delete', target: { selector: { toString: 1 }, label: 'x', context: '' } },
      },
      {
        type: 'padframe:change',
        change: { kind: 'delete', target: { selector: '#t', label: ['x'], context: '' } },
      },
      {
        type: 'padframe:change',
        change: { kind: 'delete', target: { ...TARGET, selector: 'x'.repeat(5000) } },
      },
      {
        type: 'padframe:change',
        change: { kind: 'text', target: TARGET, before: 'a', after: 'y'.repeat(2_000_000) },
      },
      { type: 'padframe:change', change: { kind: 'move', target: TARGET, dx: '4', dy: 0 } },
      {
        type: 'padframe:change',
        change: {
          kind: 'draw',
          target: TARGET,
          color: 'red',
          width: 3,
          over: [],
          points: [
            [0, 0],
            [1, 1],
          ],
        },
      },
      {
        type: 'padframe:change',
        change: {
          kind: 'draw',
          target: TARGET,
          color: '#e5484d',
          width: 3,
          over: [],
          points: Array.from({ length: 5000 }, () => [0, 0]),
        },
      },
      { type: 'padframe:note-remove', id: 7 },
      { type: 'padframe:open', url: { href: 'https://example.com' } },
      null,
      'padframe:change',
    ];
    for (const m of bad) await fromFrame(page, m);
    await settle(page);
    expect((await state(frameUrl)).changes).toEqual([]);
    expect(errors).toEqual([]);
    // What a valid change carries beyond its listed fields is not kept.
    await fromFrame(page, {
      type: 'padframe:change',
      change: {
        kind: 'delete',
        target: { ...TARGET, extra: 'x' },
        id: 'chosen',
        status: 'done',
        junk: 'y'.repeat(1000),
      },
    });
    await expect.poll(async () => (await state(frameUrl)).changes.length).toBe(1);
    const kept = (await state(frameUrl)).changes[0] as unknown as Record<string, unknown>;
    expect(kept['junk']).toBeUndefined();
    expect(kept['id']).not.toBe('chosen');
    expect(kept['status']).toBe('pending');
    expect((kept['target'] as Record<string, unknown>)['extra']).toBeUndefined();
    await page.context().close();
  });

  it('nothing the frame says sends the batch: only the Send button does', async () => {
    const { page, frameUrl } = await open(PROBE);
    const pad = (await (await fetch(`${frameUrl}api`)).json()) as {
      design: { id: string; name: string };
    };
    const { id, name } = pad.design;
    await fromFrame(page, { type: 'padframe:change', change: { kind: 'delete', target: TARGET } });
    await expect.poll(() => page.locator('#count').textContent()).toBe('1');
    const key = { key: 'Enter', code: 'Enter', meta: true, ctrl: true, alt: false, shift: false };
    for (const m of [
      { type: 'padframe:send' },
      { type: 'padframe:key', ...key },
      { type: 'padframe:key', ...key, meta: false },
      { type: 'padframe:editing', on: true },
      { type: 'padframe:editing', on: false },
      { type: 'padframe:cmd', name: 'send' },
      { type: 'pad:send', id, batch: 'abcdef012345' },
      { type: 'pad:dictate-chord' },
    ])
      await fromFrame(page, m);
    await settle(page);
    const before = await state(frameUrl);
    expect(before.batches).toEqual([]);
    expect(before.changes.map((c) => c.kind)).toEqual(['delete']);
    const delivered = (): number =>
      link.sent.filter((x) => x.event.type === 'chat.input' && x.event.message.includes(name))
        .length;
    expect(delivered()).toBe(0);
    // ⌘Enter with the list closed shows the list, which is not a Send.
    await page.locator('#panelClose').click();
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect.poll(() => page.locator('#panel').isVisible()).toBe(true);
    expect((await state(frameUrl)).batches).toEqual([]);
    // The person's own press does.
    await page.locator('#send').click();
    await expect
      .poll(async () => (await state(frameUrl)).batches.length, { timeout: 30_000 })
      .toBe(1);
    expect(delivered()).toBe(1);
    await page.context().close();
  }, 30_000);

  describe('the browser that draws pictures', () => {
    let pad: Server;
    let elsewhere: Server;
    const seen: string[] = [];
    const listen = (s: Server): Promise<number> =>
      new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));

    afterAll(() => {
      pad?.close();
      elsewhere?.close();
    });

    it('reaches the Pad’s own files and aborts file:, another host and another route of the same server', async () => {
      elsewhere = createServer((req, res) => {
        seen.push(`elsewhere ${req.url}`);
        res.setHeader('access-control-allow-origin', '*');
        res.end('x');
      });
      const elsewherePort = await listen(elsewhere);
      const design = `<!doctype html><html><head><link rel="stylesheet" href="look.css"></head>
<body><h1>Fenced</h1><img src="file:///etc/passwd"><script>
const probe = (u) => fetch(u, { mode: 'no-cors' }).then(() => 'loaded', () => 'aborted');
Promise.all([
  probe('file:///etc/passwd'),
  probe('http://127.0.0.1:${elsewherePort}/out'),
  probe('/secret'),
  probe('look.css'),
]).then((r) => fetch('report?' + r.join(',')));
</script></body></html>`;
      pad = createServer((req, res) => {
        seen.push(`pad ${req.url}`);
        res.setHeader('access-control-allow-origin', '*');
        if (req.url === '/pad/f/index.html') res.setHeader('content-type', 'text/html');
        res.end(req.url === '/pad/f/index.html' ? design : 'h1 { color: teal }');
      });
      const out = join(dir, 'fenced.png');
      const launch = vi.spyOn((await import('playwright')).chromium, 'launch');
      const filesUrl = `http://127.0.0.1:${await listen(pad)}/pad/f/`;
      await new DrawingQueue().add((open) =>
        renderThumbnails({
          open,
          device: 'desktop',
          filesUrl,
          items: [{ path: 'index.html', out }],
        }),
      );
      expect(launch).toHaveBeenCalledWith(expect.objectContaining({ chromiumSandbox: true }));
      expect(existsSync(out) && statSync(out).size).toBeGreaterThan(1000);
      expect(seen).toContain('pad /pad/f/index.html');
      expect(seen).toContain('pad /pad/f/look.css');
      expect(seen).toContain('pad /pad/f/report?aborted,aborted,aborted,loaded');
      expect(seen.filter((s) => s.startsWith('elsewhere') || s === 'pad /secret')).toEqual([]);
    }, 60_000);

    it('is one, however many Pads are made at once', async () => {
      const { chromium } = await import('playwright');
      const real = chromium.launch.bind(chromium);
      let now = 0;
      let most = 0;
      const launch = vi.spyOn(chromium, 'launch').mockImplementation(async (o) => {
        most = Math.max(most, ++now);
        const b = await real(o);
        b.on('disconnected', () => void now--);
        return b;
      });
      const urls = await Promise.all([1, 2, 3, 4].map(() => newPad('<h1>x</h1>')));
      const ids = await Promise.all(
        urls.map(async (url) => {
          const { design } = (await (await fetch(`${url}api`)).json()) as {
            design: { id: string };
          };
          return design.id;
        }),
      );
      const drawn = (id: string) => {
        const thumbs = join(dir, 'pads', id, 'thumbs');
        return existsSync(thumbs) && readdirSync(thumbs).length > 0;
      };
      await expect.poll(() => ids.every(drawn), { timeout: 30_000 }).toBe(true);
      launch.mockRestore();
      expect(most).toBe(1);
    }, 60_000);
  });
});
