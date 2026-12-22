import { test, expect } from '@playwright/test';

// Todoist: "patch chats are still loading top down and its slow".
// spec/14 § Main chat panel — a long chat paints only its newest entries,
// at the bottom, and mounts older ones as the reader scrolls up.

test.use({ viewport: { width: 1000, height: 700 } });

test('a long chat opens on its newest 60 entries and mounts older ones on scroll', async ({
  page,
}) => {
  await page.goto('/app/dev-harness.html?chat=chat_long_history');
  const stream = page.locator('.chat-stream');
  const msgs = page.locator('[data-testid="msg"]');
  await expect(page.getByText('history line 399', { exact: false })).toBeVisible();
  await expect
    .poll(async () => stream.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop), {
      timeout: 4000,
    })
    .toBeLessThan(5);
  expect(await msgs.count()).toBeLessThanOrEqual(60);
  await expect(page.getByText('history line 100 ', { exact: false })).toHaveCount(0);

  const before = await msgs.count();
  await stream.hover();
  for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -700);
  await expect.poll(async () => msgs.count()).toBeGreaterThan(before);
});

test('opening Find in chat mounts the whole transcript', async ({ page }) => {
  await page.goto('/app/dev-harness.html?chat=chat_long_history');
  await expect(page.getByText('history line 399', { exact: false })).toBeVisible();
  // The chord is dropped if it lands before the page's key handler is attached,
  // so press it until the bar is open.
  await expect(async () => {
    await page.keyboard.press('Control+f');
    await expect(page.getByTestId('chat-find')).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10000 });
  await expect.poll(async () => page.locator('[data-testid="msg"]').count()).toBe(400);
});

test('an older page prepended to the timeline keeps the rows on screen mounted', async ({
  page,
}) => {
  await page.goto('/app/dev-harness.html?chat=chat_long_history');
  const msgs = page.locator('[data-testid="msg"]');
  await expect(page.getByText('history line 399', { exact: false })).toBeVisible();

  type Store = {
    getState: () => { timelines: Record<string, unknown[]> };
    setState: (fn: (s: { timelines: Record<string, unknown[]> }) => unknown) => void;
  };
  const setTimeline = (from: number | null): Promise<void> =>
    page.evaluate((cut) => {
      const store = (window as unknown as { __store: Store }).__store;
      const w = window as unknown as { __full?: unknown[] };
      w.__full ??= store.getState().timelines['chat_long_history'];
      const next = cut === null ? w.__full! : w.__full!.slice(cut);
      store.setState((s) => ({ timelines: { ...s.timelines, chat_long_history: next } }));
    }, from);

  await setTimeline(200);
  await expect(page.getByText('history line 399', { exact: false })).toBeVisible();
  const shown = await msgs.count();
  await msgs.evaluateAll((els) => els.forEach((el) => el.setAttribute('data-mounted', '1')));

  await setTimeline(null);
  await expect(page.getByText('history line 399', { exact: false })).toBeVisible();

  expect(await page.locator('[data-testid="msg"][data-mounted="1"]').count()).toBe(shown);
});
