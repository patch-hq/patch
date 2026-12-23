import { test, expect, type Page } from '@playwright/test';
import { settingsUrl, stubSettingsApi } from './settingsHarness.js';

// Fixes from the adversarial review of the shipped onboarding
// (spec/plans/2026-12-01-onboarding-redesign.md § Design principles): copy
// buttons always answer, nothing overflows its card, a failed task reads in
// words, and the first chat has one folder control and one line of reason.

const SHOTS = process.env['PATCH_WELCOME_SHOTS'];
async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

const URI =
  'patch-pair://?nonce=NONCE-abc123def456&relay=wss%3A%2F%2Frelay.example.com&ch=channel-name-long&pk=server-key-long-enough-to-overflow-a-narrow-card';

async function openLinkDevice(page: Page, mint?: (n: number) => unknown): Promise<void> {
  await stubSettingsApi(page);
  let n = 0;
  await page.route('**/api/auth/pair/start', (r) => {
    n++;
    return r.fulfill({
      json: mint?.(n) ?? { nonce: 'NONCE-abc123def456', expiresAt: Date.now() + 300_000, uri: URI },
    });
  });
  await page.goto(settingsUrl('devices'));
  await page.getByTestId('link-device-open').click();
}

for (const [label, size] of [
  ['phone', { width: 390, height: 780 }],
  ['desktop', { width: 1280, height: 800 }],
] as const) {
  test(`Link a device → Phone never overflows its card and Close stays on screen (${label})`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await openLinkDevice(page);
    await expect(page.getByTestId('link-device-qr-canvas')).toBeVisible();
    // The long raw code is not drawn; Copy code is the way to get it.
    await expect(page.getByTestId('link-device-nonce')).toHaveCount(0);
    await expect(page.getByText(URI)).toHaveCount(0);
    const close = page.getByTestId('link-device-close');
    await expect(close).toBeVisible();
    const panel = (await page.getByTestId('link-device').boundingBox())!;
    const box = (await close.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(size.width);
    expect(box.y + box.height).toBeLessThanOrEqual(size.height);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    expect(panel.x + panel.width).toBeLessThanOrEqual(size.width);
    await shot(page, `review-link-device-${label}`);
  });
}

test('Link a device: Copy code answers Copied, or says it could not when there is no clipboard', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openLinkDevice(page);
  await page.getByTestId('link-device-copy').click();
  await expect(page.getByTestId('link-device-copy')).toHaveText('Copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(URI);

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
  });
  await page.getByTestId('link-device-copy').click();
  await expect(page.getByTestId('link-device-copy-failed')).toHaveText(
    'Couldn’t copy — select the text',
  );
});

test('a typed code that has run out is re-made one request at a time, not every second', async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 720 });
  let computerMints = 0;
  let inFlight = 0;
  let overlapped = false;
  await stubSettingsApi(page);
  await page.route('**/api/auth/pair/start', async (r) => {
    const body = r.request().postDataJSON() as { short?: boolean } | null;
    if (body?.short !== true) {
      return r.fulfill({ json: { nonce: 'p', expiresAt: Date.now() + 300_000, uri: URI } });
    }
    computerMints++;
    inFlight++;
    if (inFlight > 1) overlapped = true;
    // The first code is nearly out; every re-make is slow to answer.
    const first = computerMints === 1;
    if (!first) await new Promise((res) => setTimeout(res, 3500));
    inFlight--;
    return r.fulfill({
      json: {
        nonce: `c${computerMints}`,
        code: first ? '7KQ–M4X2P' : '9AB–CDEFG',
        expiresAt: Date.now() + (first ? 1500 : 300_000),
      },
    });
  });
  await page.goto(settingsUrl('devices'));
  await page.getByTestId('link-device-open').click();
  await page.getByTestId('link-device-computer').click();
  await expect(page.getByTestId('link-device-short')).toHaveText('7KQ–M4X2P');
  // It runs out; the new one takes 3.5s, during which nothing else is asked.
  await expect(page.getByTestId('link-device-short')).toHaveText('9AB–CDEFG', { timeout: 15_000 });
  expect(computerMints).toBe(2);
  expect(overlapped).toBe(false);
});

test('a failed bell task reads as a label on one line, the reason in words below, and Details', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await stubSettingsApi(page);
  await page.goto('/app/dev-harness.html?route=/settings/hosts');
  const label = 'Adding a computer with a rather long name that cannot fit in a narrow column';
  await page.evaluate((l) => {
    const store = (
      window as unknown as {
        __appTasks: {
          getState: () => {
            upsert: (t: unknown) => void;
            fail: (id: string, e: string, d?: string) => void;
          };
        };
      }
    ).__appTasks.getState();
    store.upsert({
      id: 'join:x',
      label: l,
      progress: null,
      figure: null,
      href: null,
      doneMessage: 'x',
      state: 'running',
      error: null,
      detail: null,
    });
    store.fail(
      'join:x',
      'It did not install. Try again from Settings → Hosts.',
      'curl: (7) no route',
    );
  }, label);
  await page.getByTestId('notif-bell').first().click();
  const row = page.getByTestId('notif-task-join:x');
  await expect(row).toContainText('It did not install.');
  await expect(page.getByTestId('notif-task-detail-join:x-text')).toBeHidden();
  const labelBox = (await row.locator('.notif-task-label').boundingBox())!;
  const rowBox = (await row.boundingBox())!;
  const lineHeight = await row
    .locator('.notif-task-label')
    .evaluate((el) => parseFloat(getComputedStyle(el).lineHeight) || 20);
  // One line, using the width of the row rather than a narrow column.
  expect(labelBox.height).toBeLessThanOrEqual(lineHeight * 1.6);
  expect(labelBox.width).toBeGreaterThan(rowBox.width * 0.6);
  await expect(row.locator('.notif-task-label')).toHaveAttribute('title', label);
  // The dismiss sits at the right of the label's line.
  const x = (await row.getByRole('button', { name: 'Dismiss' }).boundingBox())!;
  expect(x.x + x.width).toBeGreaterThan(rowBox.x + rowBox.width - 24);
  expect(Math.abs(x.y - labelBox.y)).toBeLessThan(24);
  await row.getByText('Details').click();
  await expect(row).toContainText('curl: (7) no route');
  await shot(page, 'review-bell-failed');
});

test('the first chat with no provider has one line, one link and one folder control', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.route('**/api/models*', (r) =>
    r.fulfill({ status: 502, json: { error: 'upstream' } }),
  );
  await stubSettingsApi(page);
  await page.addInitScript(() => localStorage.removeItem('patch.newChat.last.v1'));
  // Open on a page that is not the new chat, forget every chat, then come to a
  // new chat: a first chat, with nothing to remember, so no folder is chosen yet.
  await page.goto('/app/dev-harness.html?route=/settings/hosts');
  await page.evaluate(() =>
    (window as unknown as { __chatStore: { setState: (s: unknown) => void } }).__chatStore.setState(
      { chats: {} },
    ),
  );
  await page.getByTestId('new-chat-fab').first().click();
  const reason = page.getByTestId('new-chat-setup-reason');
  await expect(reason).toHaveText('Connect a provider to send.');
  await expect(reason.getByRole('link')).toHaveCount(1);
  await expect(page.getByTestId('folder-invite-choose')).toBeVisible();
  // The Project pill would be a second way to do what Choose a folder does.
  await expect(page.getByTestId('new-chat-folder-pill')).toHaveCount(0);
  await page.getByTestId('folder-invite-choose').click();
  await expect(page.getByTestId('folder-popup')).toBeVisible();
  await shot(page, 'review-first-chat');
});
