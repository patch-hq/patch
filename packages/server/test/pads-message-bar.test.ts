// Pads — the message bar (spec/14 § Pads), in a REAL browser: what is typed or dictated in it goes
// to the owning chat with the pending changes or on its own, and is never lost or sent unseen.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Browser, BrowserContextOptions, Page } from 'playwright';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import type { WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { padWriteUrl } from './helpers/pad-write-url.js';
import { actAsPadSurface } from './helpers/pad-surface.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const window: any;

const DESIGN = '<!doctype html><html><body><h1 id="t">Credit</h1></body></html>';

describe('the message bar of a pad', () => {
  let dir: string;
  let browser: Browser;
  let built: Awaited<ReturnType<typeof buildAll>>;
  let link: InProcessHostLink;
  let base: string;
  let bearer: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-pad-bar-'));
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
    return frameUrl;
  };
  const addChange = async (frameUrl: string): Promise<void> => {
    const r = await fetch(`${frameUrl}api/changes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        screen: 'index',
        kind: 'delete',
        target: { selector: '#t', label: 'h1#t "Credit"' },
      }),
    });
    expect(r.ok).toBe(true);
  };
  const DESKTOP = { viewport: { width: 1280, height: 800 } };
  const PHONE = { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true };
  /** The Pad open in a surface; what the editor asks of the microphone is kept in `asked()`. */
  const open = async (frameUrl: string, size: BrowserContextOptions, surface = true) => {
    const page = await (await browser.newContext(size)).newPage();
    if (surface) await actAsPadSurface(page, bearer);
    await page.addInitScript(() => {
      window.asked = [];
      window.addEventListener('message', (e: any) => {
        if (e.data?.type === 'pad:dictate') window.asked.push(e.data.action);
      });
    });
    await page.goto(frameUrl);
    await page.frameLocator('#frame').locator('body').waitFor({ state: 'attached' });
    return page;
  };
  const asked = (page: Page) => page.evaluate(() => window.asked);
  const say = (page: Page, m: object) =>
    page.evaluate((d) => window.postMessage({ type: 'pad:dictation', ...d }, '*'), m);
  const delivered = (): string[] =>
    link.sent.flatMap((s) => (s.event.type === 'chat.input' ? [s.event.message ?? ''] : []));
  const value = (page: Page) => page.locator('#message').inputValue();

  it('sends a message on its own, shows it under Sent, and empties the bar', async () => {
    const page = await open(await newPad(), DESKTOP);
    expect(await page.locator('#send').isDisabled()).toBe(true);
    const before = delivered().length;
    await page.locator('#message').fill('Make it bigger');
    await page.keyboard.press('Enter');
    await expect.poll(() => delivered().length).toBe(before + 1);
    expect(delivered().at(-1)).toContain('The user typed this message:\nMake it bigger');
    await expect.poll(() => page.locator('#history .said').textContent()).toBe('Make it bigger');
    expect(await value(page)).toBe('');
    expect(await page.locator('#send').isDisabled()).toBe(true);
    await page.context().close();
  }, 60_000);

  it('phone: the bar shows with the list closed; a message going with changes opens the list first', async () => {
    const frameUrl = await newPad();
    await addChange(frameUrl);
    const page = await open(frameUrl, PHONE);
    await expect.poll(() => page.locator('#count').textContent()).toBe('1');
    expect(await page.locator('#message').isVisible()).toBe(true);
    expect(await page.locator('#pending').isVisible()).toBe(false);
    const stage = await page.locator('#stage').boundingBox();
    const before = delivered().length;
    await page.locator('#message').fill('And this');
    await page.locator('#send').tap();
    await expect.poll(() => page.locator('#pending').isVisible()).toBe(true);
    // The list opens over the design, which keeps its size.
    expect(await page.locator('#stage').boundingBox()).toEqual(stage);
    expect(delivered()).toHaveLength(before);
    await page.locator('#send').tap();
    await expect.poll(() => delivered().length, { timeout: 30_000 }).toBe(before + 1);
    expect(delivered().at(-1)).toContain('The user sent 1 change and a message');
    expect(delivered().at(-1)).toContain('And this');
    await page.context().close();
  }, 60_000);

  it('dictates into the bar; Send pressed meanwhile goes once the words are in', async () => {
    const page = await open(await newPad(), PHONE);
    const before = delivered().length;
    await page.locator('#messageField .mic').tap();
    await expect
      .poll(() => page.locator('#message').getAttribute('placeholder'))
      .toBe('Listening…');
    await page.locator('#send').tap();
    await expect.poll(() => asked(page)).toEqual(['start', 'stop']);
    expect(delivered()).toHaveLength(before);
    await say(page, { status: 'done', text: 'Bolder heading' });
    await expect.poll(() => delivered().length).toBe(before + 1);
    expect(delivered().at(-1)).toContain('Bolder heading');
    await page.context().close();
  }, 60_000);

  it('a dictation that fails or is cancelled sends nothing and keeps what was typed', async () => {
    const page = await open(await newPad(), DESKTOP);
    const before = delivered().length;
    await page.locator('#message').fill('Typed');
    await page.locator('#messageField .mic').click();
    await page.locator('#send').click();
    await say(page, { status: 'error', message: 'quota' });
    await expect.poll(() => page.locator('#toast').textContent()).toContain('quota');
    await page.locator('#messageField .mic').click();
    await page.locator('#messageCancel').click();
    await expect.poll(() => asked(page)).toEqual(['start', 'stop', 'start', 'cancel']);
    expect(await page.locator('#messageCancel').isVisible()).toBe(false);
    expect(await value(page)).toBe('Typed');
    expect(delivered()).toHaveLength(before);
    await page.context().close();
  }, 60_000);

  it('ending a note leaves a dictation into the bar alone', async () => {
    const page = await open(await newPad(), DESKTOP);
    await page.locator('#messageField .mic').click();
    await page.locator('#frame').click({ position: { x: 5, y: 5 }, force: true, trial: true });
    await page.keyboard.press('n');
    const at = (await page.locator('#layer').boundingBox())!;
    await page.mouse.click(at.x + 200, at.y + 200);
    await page.locator('.note.draft textarea').waitFor();
    await page.keyboard.press('Escape');
    expect(await asked(page)).toEqual(['start']);
    await say(page, { status: 'done', text: 'Still here' });
    await expect.poll(() => value(page)).toBe('Still here');
    await page.context().close();
  }, 60_000);

  it('what is typed survives a reload, and an app that cannot pass it on says so and keeps it', async () => {
    const page = await open(await newPad(), DESKTOP, false);
    await page.locator('#message').fill('Not sent yet');
    await page.reload();
    await expect.poll(() => value(page)).toBe('Not sent yet');
    await page.evaluate(() => window.postMessage({ type: 'pad:host', send: true }, '*'));
    await page.locator('#send').click();
    await expect.poll(() => page.locator('#toast').textContent()).toBe('Update Patch to send');
    expect(await value(page)).toBe('Not sent yet');
    await page.context().close();
  }, 60_000);
});
