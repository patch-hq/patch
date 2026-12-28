import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import {
  badLink,
  entryText,
  startRealStack,
  withAccountConnected,
  type BadLink,
  type RealStack,
} from './support/realStack.js';

// spec/12 § Surface → server disconnect: on a link that is slow, half-open or dropping, the surface finds the
// truth within the answer limit and recovers alone. Against a REAL server and host with the real web app.

test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 1280, height: 800 } });

let stack: RealStack;
let device = 0;

const CHAT = 'chat-bad-link';
const BIG = 'chat-bad-link-big';
const WEIGHT = 3000;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  stack = await startRealStack();
  await stack.seedChat(CHAT, 5, 'bad link');
  await stack.seedChat(BIG, 200, 'bad link big', WEIGHT);
});

test.afterAll(async () => {
  await stack?.close();
});

async function newDevice(
  browser: Browser,
): Promise<{ ctx: BrowserContext; page: Page; link: BadLink }> {
  const credential = await stack.credential(`bad-link-${++device}`);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript((jwt) => {
    if (location.protocol === 'http:') window.localStorage.setItem('patch.credential.v1', jwt);
  }, credential);
  const page = await ctx.newPage();
  await withAccountConnected(page);
  return { ctx, page, link: await badLink(page) };
}

/** The distinct messages with this text that reached the host, by the id the device gave each. */
const reachedHost = (text: string): string[] => [
  ...new Set(stack.harness.inputsReceived.filter((i) => i.message === text).map((i) => i.localId)),
];

const openChat = async (page: Page, chatId: string, last: number): Promise<void> => {
  await page.goto(`${stack.appUrl}/app/chats/${chatId}`);
  await expect(page.getByText(entryText(last))).toBeVisible({ timeout: 60_000 });
};

async function send(page: Page, text: string): Promise<void> {
  await page.getByTestId('composer-input').fill(text);
  await page.getByTestId('composer-input').press('Enter');
}

test('a message sent into a dead link is found out, and delivered once, within about 15s', async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const { ctx, page, link } = await newDevice(browser);
  try {
    await openChat(page, CHAT, 4);
    await page.waitForTimeout(3000);
    const dials = link.dials;
    link.dead();
    link.heal();
    const text = 'sent into a dead link';
    const sentAt = Date.now();
    await send(page, text);
    await expect
      .poll(() => reachedHost(text).length, { timeout: 25_000, intervals: [250] })
      .toBe(1);
    const took = Date.now() - sentAt;
    console.log(`dead link: delivered after ${took}ms`);
    expect(took).toBeLessThan(17_000);
    expect(link.dials).toBe(dials + 1);
    await expect(page.getByText(text, { exact: true })).toHaveCount(1);
    await page.waitForTimeout(3000);
    expect(reachedHost(text)).toHaveLength(1);
  } finally {
    await ctx.close();
  }
});

test('messages to a side thread wait out a lost link, and each reaches the host once, in order', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const chatId = 'chat-side-link';
  const branchId = `${chatId}-b1`;
  await stack.seedChat(chatId, 5, 'side link');
  const branch = (id: string, over: object = {}): object => ({
    branchId: id,
    parentBranchId: null,
    forkFromSeq: null,
    label: 'main',
    createdAt: 0,
    ...over,
  });
  stack.harness.link.send({
    type: 'chat.branches',
    chatId,
    activeBranchId: `${chatId}-b0`,
    branches: [
      branch(`${chatId}-b0`),
      branch(branchId, {
        parentBranchId: `${chatId}-b0`,
        forkFromSeq: 2,
        label: 'side 1',
        createdAt: 1,
        sideThread: true,
      }),
    ],
  } as never);
  const { ctx, page, link } = await newDevice(browser);
  try {
    await openChat(page, chatId, 4);
    await page.getByTestId(`side-thread-marker-${branchId}`).click();
    const composer = page.getByTestId(`stp-composer-${branchId}`);
    await expect(composer).toBeVisible();

    link.down();
    for (const text of ['side one', 'side two']) {
      await composer.fill(text);
      await page.getByTestId(`stp-send-${branchId}`).click();
    }
    const unsent = page.getByTestId('stp-unsent');
    await expect(unsent).toHaveCount(2);
    await expect(unsent.first()).toContainText('Sends when you’re back online', {
      timeout: 30_000,
    });
    await page.screenshot({ path: 'test-results/side-thread-link-down.png' });
    expect(reachedHost('side one')).toHaveLength(0);

    link.heal();
    await expect.poll(() => reachedHost('side two').length, { timeout: 60_000 }).toBe(1);
    expect(reachedHost('side one')).toHaveLength(1);
    const sides = stack.harness.inputsReceived.filter((i) => i.message.startsWith('side '));
    expect(new Set(sides.map((i) => i.branchId))).toEqual(new Set([branchId]));
    expect(sides[0]!.message).toBe('side one');
    await expect(page.getByTestId('delivery-pending')).toHaveCount(0, { timeout: 60_000 });
  } finally {
    await ctx.close();
  }
});

test('a file whose upload answer is lost arrives once, and never comes back to the message box', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { ctx, page, link } = await newDevice(browser);
  try {
    const chatId = 'chat-lost-answer';
    await stack.harness.daemon.spawner.spawn({
      folder: stack.harness.folder,
      prompt: 'hello',
      chatId,
    });
    const open = async (): Promise<void> => {
      await page.goto(`${stack.appUrl}/app/chats/${chatId}`);
      await expect(page.getByText('hello', { exact: true }).first()).toBeVisible({
        timeout: 30_000,
      });
    };
    await open();
    // The server takes the first upload, but the link goes before its answer; no request to clear the draft lands.
    let uploads = 0;
    await page.route('**/api/chats/*/attachment', async (route) => {
      uploads += 1;
      if (uploads > 1) return route.continue();
      await route.fetch();
      link.down();
      await route.abort('connectionreset');
      setTimeout(link.heal, 1000);
    });
    await page.route('**/api/chats/*/attachments/detach', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }),
    );
    await page.setInputFiles('[data-testid="composer-file-input"]', {
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('some notes'),
    });
    const text = 'read these notes';
    await send(page, text);
    await expect.poll(() => reachedHost(text).length, { timeout: 60_000 }).toBe(1);
    expect(uploads).toBeGreaterThan(1);
    const [sent] = stack.harness.inputsReceived.filter((i) => i.message === text);
    expect(sent!.attachments).toHaveLength(1);
    await expect(page.getByTestId('composer-attachment')).toHaveCount(0);
    await open();
    await page.waitForTimeout(1500);
    await expect(page.getByTestId('composer-attachment')).toHaveCount(0);
    expect(reachedHost(text)).toHaveLength(1);
  } finally {
    await ctx.close();
  }
});

test('a link with an 8s round trip stays connected for a minute', async ({ browser }) => {
  test.setTimeout(180_000);
  const { ctx, page, link } = await newDevice(browser);
  try {
    link.slow(4000);
    await openChat(page, CHAT, 4);
    const dials = link.dials;
    for (let i = 0; i < 30; i++) {
      await page.waitForTimeout(2000);
      expect(link.dials).toBe(dials);
      await expect(page.getByTestId('offline-line')).toHaveCount(0);
    }
  } finally {
    await ctx.close();
  }
});

test('a link that drops every 5s still finishes loading what the device missed', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const { ctx, page, link } = await newDevice(browser);
  try {
    await openChat(page, BIG, 199);
    link.down();
    stack.say(BIG, 200, 300, WEIGHT);
    await page.waitForTimeout(1500);
    link.slow(600);
    link.drop(5000);
    const dials = link.dials;
    await expect(page.getByText(entryText(499))).toBeVisible({ timeout: 180_000 });
    console.log(`drops: ${link.drops}, dials since: ${link.dials - dials}`);
    expect(link.drops).toBeGreaterThanOrEqual(2);
  } finally {
    await ctx.close();
  }
});

test('a change of route on a link that has gone silent redials at once', async ({ browser }) => {
  test.setTimeout(90_000);
  const { ctx, page, link } = await newDevice(browser);
  try {
    await openChat(page, CHAT, 4);
    await page.waitForTimeout(3000);
    const dials = link.dials;
    link.dead();
    link.heal();
    const at = Date.now();
    await page.evaluate(() => {
      const onLine = (on: boolean): void => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => on });
        window.dispatchEvent(new Event(on ? 'online' : 'offline'));
      };
      onLine(false);
      onLine(true);
    });
    await expect.poll(() => link.dials, { timeout: 5_000 }).toBe(dials + 1);
    console.log(`route change: redialled after ${Date.now() - at}ms`);
    await send(page, 'after the change');
    await expect(page.getByTestId('delivery-pending')).toHaveCount(0, { timeout: 10_000 });
  } finally {
    await ctx.close();
  }
});
