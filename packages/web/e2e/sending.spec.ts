import { mkdirSync } from 'node:fs';
import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import {
  badLink,
  startRealStack,
  withAccountConnected,
  type BadLink,
  type RealStack,
} from './support/realStack.js';

// spec/12 § Offline: a message the server has not confirmed says Sending… after a second, with Retry, and
// however often Retry is pressed it is one message and one reply. Against a REAL server and host with the real web app.

test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 1280, height: 800 } });

const SHOTS = process.env['SENDING_SHOTS'];
let stack: RealStack;
let device = 0;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  stack = await startRealStack();
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  await stack?.close();
});

async function newDevice(
  browser: Browser,
): Promise<{ ctx: BrowserContext; page: Page; link: BadLink; chatId: string }> {
  const credential = await stack.credential(`sending-${++device}`);
  const res = await stack.harness.built.app.inject({
    method: 'POST',
    url: '/api/chats',
    headers: { authorization: `Bearer ${credential}` },
    payload: { hostId: stack.harness.hostId, folder: stack.harness.folder },
  });
  expect(res.statusCode).toBe(202);
  const chatId = (res.json() as { chatId: string }).chatId;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript((jwt) => {
    if (location.protocol === 'http:') window.localStorage.setItem('patch.credential.v1', jwt);
  }, credential);
  const page = await ctx.newPage();
  await withAccountConnected(page);
  const link = await badLink(page);
  await page.goto(`${stack.appUrl}/app/chats/${chatId}`);
  await expect(page.getByTestId('composer-input')).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(2000);
  return { ctx, page, link, chatId };
}

const reachedHost = (text: string): string[] => [
  ...new Set(stack.harness.inputsReceived.filter((i) => i.message === text).map((i) => i.localId)),
];

const shot = async (page: Page, name: string): Promise<void> => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

async function send(page: Page, text: string): Promise<void> {
  await page.getByTestId('composer-input').fill(text);
  await page.getByTestId('composer-input').press('Enter');
}

for (const [name, impair] of [
  ['a dead link', (link: BadLink) => link.dead()],
  ['a slow link', (link: BadLink) => link.slow(3000)],
] as const) {
  test(`on ${name} the message says Sending… with Retry, and pressing Retry three times is still one message and one reply`, async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const { ctx, page, link } = await newDevice(browser);
    const tag = name.replace(/\s/g, '-');
    const text = `sent on ${name}`;
    try {
      impair(link);
      const sentAt = Date.now();
      await send(page, text);
      await expect(page.getByTestId('delivery-pending')).toHaveText(/Sending…\s*Retry/, {
        timeout: 5000,
      });
      expect(Date.now() - sentAt).toBeGreaterThanOrEqual(900);
      await shot(page, `${tag}-1-sending`);
      for (let i = 0; i < 3; i++) await page.getByTestId('delivery-retry-now').click();
      await shot(page, `${tag}-2-after-retry`);
      link.heal();
      await expect
        .poll(() => reachedHost(text).length, { timeout: 60_000, intervals: [250] })
        .toBe(1);
      await expect(page.getByTestId('delivery-pending')).toHaveCount(0, { timeout: 30_000 });
      await expect(page.locator('.msg-assistant', { hasText: text })).toHaveCount(1, {
        timeout: 30_000,
      });
      await page.waitForTimeout(3000);
      await shot(page, `${tag}-3-delivered`);
      expect(reachedHost(text)).toHaveLength(1);
      await expect(page.locator('.msg-assistant', { hasText: text })).toHaveCount(1);
      await expect(page.locator('.msg-user', { hasText: text })).toHaveCount(1);
    } finally {
      await ctx.close();
    }
  });
}
