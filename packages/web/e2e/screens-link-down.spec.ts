import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import {
  badLink,
  startRealStack,
  withAccountConnected,
  type BadLink,
  type RealStack,
} from './support/realStack.js';

// spec/12 § Loading: every screen that fetches has what it holds, loading, waiting for the connection and
// failed with Retry. Waiting says so (it looks unlike loading), has a way back, and fills in by itself when the
// link is back. Against a REAL server and the real web app, each moved screen opened with the link down, then healed.

test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 1280, height: 800 } });

let stack: RealStack;
let device = 0;
const CHAT = 'chat-link-down';
const WORDS = "Opens when you're back online";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  stack = await startRealStack();
  await stack.seedChat(CHAT, 5, 'link down');
});
test.afterAll(async () => {
  await stack?.close();
});

/** A device that has already opened the app once, so it holds its settings, then reopens it with the link down. */
async function offlineDevice(
  browser: Browser,
): Promise<{ ctx: BrowserContext; page: Page; link: BadLink }> {
  const credential = await stack.credential(`link-down-${++device}`);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript((jwt) => {
    if (location.protocol === 'http:' && !window.localStorage.getItem('patch.credential.v1'))
      window.localStorage.setItem('patch.credential.v1', jwt);
  }, credential);
  const first = await ctx.newPage();
  await withAccountConnected(first);
  await first.goto(`${stack.appUrl}/app/`);
  await expect(first.getByTestId('app-shell')).toBeVisible({ timeout: 30_000 });
  await first.close();
  const page = await ctx.newPage();
  await withAccountConnected(page);
  const link = await badLink(page);
  link.down();
  await link.rest.down(/^\/api\//);
  return { ctx, page, link };
}

const heal = (link: BadLink): void => {
  link.rest.heal();
  link.heal();
};

test('a chat the device has no copy of waits for the link, keeps a way back, and opens when it returns', async ({
  browser,
}) => {
  const { ctx, page, link } = await offlineDevice(browser);
  try {
    await page.goto(`${stack.appUrl}/app/chats/chat-never-seen`);
    await expect(page.getByTestId('load-waiting')).toContainText(WORDS);
    await expect(page.getByTestId('chat-missing-manager')).toBeVisible();
    await expect(page.getByText('Loading chat…')).toHaveCount(0);
    heal(link);
    await expect(page.getByText('Chat not found')).toBeVisible({ timeout: 30_000 });
  } finally {
    await ctx.close();
  }
});

test("a chat's first page of history waits for the link rather than claiming the chat is empty", async ({
  browser,
}) => {
  const { ctx, page, link } = await offlineDevice(browser);
  try {
    await page.goto(`${stack.appUrl}/app/chats/${CHAT}`);
    await expect(page.getByTestId('load-waiting')).toContainText(WORDS);
    await expect(page.getByTestId('empty-chat')).toHaveCount(0);
    heal(link);
    await expect(page.getByTestId('load-waiting')).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByText('entry-000004')).toBeVisible({ timeout: 30_000 });
  } finally {
    await ctx.close();
  }
});

test('the jobs list waits for the link and fills in by itself when it is back', async ({
  browser,
}) => {
  const { ctx, page, link } = await offlineDevice(browser);
  try {
    await page.goto(`${stack.appUrl}/app/jobs`);
    await expect(page.getByTestId('load-waiting')).toContainText(WORDS);
    await expect(page.getByTestId('load-loading')).toHaveCount(0);
    heal(link);
    await expect(page.getByTestId('jobs-empty')).toBeVisible({ timeout: 30_000 });
  } finally {
    await ctx.close();
  }
});
