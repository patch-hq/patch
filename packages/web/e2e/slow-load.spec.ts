import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { badLink, startRealStack, type BadLink, type RealStack } from './support/realStack.js';

// spec/12 § Loading: a screen that loads something shows it, shows the saved copy, or says Still loading
// with Retry; a read on a connection that may be dead goes again by itself. Against a REAL server and the
// real web app, with REST calls made slow, dead or refused.

test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 1280, height: 800 } });

let stack: RealStack;
let device = 0;
const JOBS = /\/api\/jobs/;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  stack = await startRealStack();
});
test.afterAll(async () => {
  await stack?.close();
});

async function newDevice(
  browser: Browser,
  context?: BrowserContext,
): Promise<{ ctx: BrowserContext; page: Page; link: BadLink }> {
  const credential = await stack.credential(`slow-load-${++device}`);
  const ctx = context ?? (await browser.newContext({ viewport: { width: 1280, height: 800 } }));
  await ctx.addInitScript((jwt) => {
    if (location.protocol === 'http:' && !window.localStorage.getItem('patch.credential.v1'))
      window.localStorage.setItem('patch.credential.v1', jwt);
  }, credential);
  const page = await ctx.newPage();
  return { ctx, page, link: await badLink(page) };
}

const jobsUrl = (): string => `${stack.appUrl}/app/jobs`;

test('a list nothing answers says Still loading within seconds, and Retry shows it once the link answers', async ({
  browser,
}) => {
  const { ctx, page, link } = await newDevice(browser);
  try {
    await link.rest.dead(JOBS);
    await page.goto(jobsUrl());
    await expect(page.getByTestId('load-loading')).toBeVisible();
    await expect(page.getByTestId('load-slow')).toBeVisible({ timeout: 12_000 });
    await expect(page.getByTestId('load-slow')).toContainText('Still loading');
    link.rest.heal();
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByTestId('jobs-empty')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('load-slow')).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});

test('Retry sends a new request while the first one stays stuck for good', async ({ browser }) => {
  const { ctx, page } = await newDevice(browser);
  try {
    let asked = 0;
    // The first request is never answered, before or after Retry: only a second one can fill the page.
    await page.route(/\/api\/server$/, (route) => (++asked === 1 ? undefined : route.continue()));
    await page.goto(`${stack.appUrl}/app/settings/server`);
    await expect(page.getByText('Still loading')).toBeVisible({ timeout: 40_000 });
    expect(asked).toBe(1);
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByTestId('server-version')).toBeVisible({ timeout: 10_000 });
    expect(asked).toBe(2);
  } finally {
    await ctx.close();
  }
});

test('a list the device already holds is shown, and says nothing while the server does not answer', async ({
  browser,
}) => {
  const first = await newDevice(browser);
  try {
    await first.page.goto(jobsUrl());
    await expect(first.page.getByTestId('jobs-empty')).toBeVisible({ timeout: 30_000 });
    const second = await newDevice(browser, first.ctx);
    await second.link.rest.dead(JOBS);
    await second.page.goto(jobsUrl());
    await expect(second.page.getByTestId('jobs-empty')).toBeVisible();
    await second.page.waitForTimeout(10_000);
    await expect(second.page.getByTestId('load-slow')).toHaveCount(0);
    await expect(second.page.getByTestId('load-failed')).toHaveCount(0);
  } finally {
    await first.ctx.close();
  }
});

test('a read left hanging when the socket is replaced goes again by itself', async ({
  browser,
}) => {
  const { ctx, page, link } = await newDevice(browser);
  try {
    await page.goto(`${stack.appUrl}/app/`);
    await expect(page.getByTestId('composer-input')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => link.dials).toBeGreaterThan(0);
    await page.waitForTimeout(2000);
    await link.rest.dead(JOBS);
    await page.getByTestId('nav-jobs').click();
    await expect(page.getByTestId('load-loading')).toBeVisible();
    link.rest.heal();
    link.down();
    await page.waitForTimeout(1500);
    link.heal();
    await expect(page.getByTestId('jobs-empty')).toBeVisible({ timeout: 30_000 });
  } finally {
    await ctx.close();
  }
});

test('a read that takes longer than the link lasts still finishes, with a bounded number of requests', async ({
  browser,
}) => {
  const { ctx, page, link } = await newDevice(browser);
  try {
    let asked = 0;
    page.on('request', (r) => void (JOBS.test(new URL(r.url()).pathname) && asked++));
    await link.rest.slow(12_000, JOBS);
    link.drop(5000);
    await page.goto(jobsUrl());
    await expect(page.getByTestId('jobs-empty')).toBeVisible({ timeout: 60_000 });
    expect(link.drops).toBeGreaterThanOrEqual(2);
    expect(asked).toBeLessThanOrEqual(5);
  } finally {
    await ctx.close();
  }
});
