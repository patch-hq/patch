import { test, expect, type Browser, type Page } from '@playwright/test';
import {
  startRealStack,
  badLink,
  withAccountConnected,
  type RealStack,
} from './support/realStack.js';

// Two devices edit one chat's draft. The one that was offline typed FIRST and reconnects LAST: the server must
// keep the newer edit, both screens must show it, the device that lost must say what it lost, and putting that
// back must make it the newest edit on both.

let stack: RealStack;
let device = 0;
const CHAT = 'chat-draft-newest';

test.beforeAll(async () => {
  test.setTimeout(300_000);
  stack = await startRealStack();
  await stack.seedChat(CHAT, 3, 'draft newest');
});

test.afterAll(async () => {
  await stack?.close();
});

async function open(
  browser: Browser,
): Promise<{ page: Page; link: Awaited<ReturnType<typeof badLink>> }> {
  const credential = await stack.credential(`draft-newest-${++device}`);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript((jwt) => {
    if (location.protocol === 'http:') window.localStorage.setItem('patch.credential.v1', jwt);
  }, credential);
  const page = await ctx.newPage();
  await withAccountConnected(page);
  const link = await badLink(page);
  await page.goto(`${stack.appUrl}/app/chats/${CHAT}`);
  await expect(page.getByTestId('composer-input')).toBeEnabled({ timeout: 60_000 });
  return { page, link };
}

test('the newest edit wins on both devices; the one that lost says so and can put its words back', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const a = await open(browser);
  const b = await open(browser);
  const boxA = a.page.getByTestId('composer-input');
  const boxB = b.page.getByTestId('composer-input');

  a.link.down();
  await boxA.fill('typed first, offline');
  await a.page.waitForTimeout(500);
  await boxB.fill('typed later, online');
  await b.page.waitForTimeout(500);
  await a.page.getByTestId('composer-input').blur();
  a.link.heal();

  await expect(boxA).toHaveValue('typed later, online', { timeout: 60_000 });
  await expect(boxB).toHaveValue('typed later, online');
  const toast = a.page.getByTestId('toast');
  await expect(toast).toContainText('Draft replaced by a newer edit');
  await expect(toast).toContainText('typed first, offline');
  await expect(b.page.getByTestId('toast')).toHaveCount(0);

  await toast.getByText('Put back').click();
  await expect(boxA).toHaveValue('typed first, offline');
  // B's box has the cursor in it, so what arrives waits until it is left.
  await boxB.blur();
  await expect(boxB).toHaveValue('typed first, offline', { timeout: 30_000 });
});
