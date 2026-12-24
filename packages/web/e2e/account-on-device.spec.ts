import { test, expect, type BrowserContext } from '@playwright/test';
import {
  entryText,
  startRealStack,
  withAccountConnected,
  type RealStack,
} from './support/realStack.js';

// spec/12 § Whose data it is, against a REAL server and the real web app: what a refusal, another tab's
// sign-out and a failed handover from the desktop shell leave on the page.

let stack: RealStack;
let device = 0;
const KEY = 'patch.credential.v1';

test.beforeAll(async () => {
  test.setTimeout(120_000);
  stack = await startRealStack();
  await stack.seedChat('chat-owner', 3, 'owner');
});
test.afterAll(async () => stack?.close());

async function signIn(ctx: BrowserContext): Promise<string> {
  const jwt = await stack.credential(`owner-${++device}`);
  const page = await ctx.newPage();
  await page.goto(`${stack.appUrl}/app/`);
  await page.evaluate(([k, v]) => window.localStorage.setItem(k!, v!), [KEY, jwt]);
  await page.close();
  return jwt;
}
const chat = (): string => `${stack.appUrl}/app/chats/chat-owner`;

test('a refused session keeps the draft, and it is there after signing in again', async ({
  context,
}) => {
  const jwt = await signIn(context);
  const page = await context.newPage();
  await withAccountConnected(page);
  await page.goto(chat());
  await expect(page.getByText(entryText(2))).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('composer-input').fill('words not yet sent');
  await page.waitForTimeout(1000);
  await page.unrouteAll({ behavior: 'wait' });
  await page.evaluate(
    ([k, v]) => window.localStorage.setItem(k!, v!),
    [KEY, `${jwt.slice(0, jwt.lastIndexOf('.'))}.${'A'.repeat(86)}`],
  );
  await page.reload();
  await expect(page.getByRole('button', { name: 'Paste a token' })).toBeVisible({
    timeout: 30_000,
  });
  await expect
    .poll(() => page.evaluate((k) => window.localStorage.getItem(k), KEY), { timeout: 30_000 })
    .toBeNull();
  // The refused page reloads itself, so the same account signs in again on a page of its own.
  await page.close();
  const again = await context.newPage();
  await again.goto(`${stack.appUrl}/app/`);
  await again.evaluate(([k, v]) => window.localStorage.setItem(k!, v!), [KEY, jwt]);
  await withAccountConnected(again);
  await again.goto(chat());
  await expect(again.getByText(entryText(2))).toBeVisible({ timeout: 60_000 });
  await expect(again.getByTestId('composer-input')).toHaveValue('words not yet sent');
});

test('signing out in one tab takes the other to the sign-in screen', async ({ context }) => {
  await signIn(context);
  const one = await context.newPage();
  const two = await context.newPage();
  for (const p of [one, two]) {
    await p.goto(chat());
    await expect(p.getByText(entryText(2))).toBeVisible({ timeout: 60_000 });
  }
  await one.evaluate((k) => window.localStorage.removeItem(k), KEY);
  await expect(two.getByText(entryText(2))).toHaveCount(0, { timeout: 15_000 });
  await expect(two.getByTestId('composer-input')).toHaveCount(0);
});

test('the credential the shell hands over signs the window in', async ({ context }) => {
  const jwt = await stack.credential(`owner-${++device}`);
  await context.addInitScript(() => {
    (window as { patch?: unknown }).patch = {};
  });
  const page = await context.newPage();
  await page.goto(`${stack.appUrl}/app/#credential=${jwt}`);
  await expect
    .poll(() => page.evaluate((k) => window.localStorage.getItem(k), KEY), { timeout: 15_000 })
    .toBe(jwt);
  expect(page.url()).not.toContain('credential');
});

test('a handover from the shell that is not a credential says so, not a blank page', async ({
  context,
}) => {
  await context.addInitScript(() => {
    (window as { patch?: unknown }).patch = {};
  });
  const page = await context.newPage();
  await page.goto(`${stack.appUrl}/app/#credential=nonsense`);
  await expect(page.getByTestId('app-error')).toBeVisible({ timeout: 15_000 });
});
