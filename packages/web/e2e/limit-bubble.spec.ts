import { test, expect, type Page } from '@playwright/test';

// spec/12 § A usage or rate limit — what a person is shown when a turn cannot
// run yet.
//
// This is in a REAL browser rather than jsdom for the two things jsdom cannot
// judge: where the notice sits in the document (it has to be inside the
// transcript, under the last message — it used to be a strip in the chrome),
// and whether the countdown actually counts (a countdown that does not count is
// a timestamp with extra steps).
//
// The sentence it replaced was "Extra usage limit on Default, resuming at 15:40
// (in 1 h)", which named a limit nobody had reached — overage is the OVERFLOW
// that covers for the session and week, not something a person spends — gave a
// clock time instead of a wait, and used a unit symbol nobody says out loud.

const HARNESS = '/app/dev-harness.html?chat=chat_md';

/** Park `chat_md` on a limit, exactly as a `chat.state` from the host would. */
async function park(
  page: Page,
  block: Record<string, unknown>,
  msFromNow = 63 * 60_000,
): Promise<void> {
  await page.evaluate(
    ({ block: b, ms }) => {
      const w = window as unknown as {
        __store: {
          getState: () => {
            chats: Record<string, { hostId: string; folder: string }>;
            applyEvent: (e: unknown) => void;
          };
        };
        __presenceStore: { getState: () => { setHostReport: (e: unknown) => void } };
      };
      w.__presenceStore.getState().setHostReport({
        type: 'host.host',
        voiceLocal: { whisper: false, parakeet: false, kokoro: false },
        voiceCatalog: {},
        hostId: 'd1',
        hostName: 'box',
        backends: [],
        components: [],
        autoResumeRateLimit: true,
      });
      const row = w.__store.getState().chats['chat_md']!;
      const at = Date.now() + ms;
      w.__store.getState().applyEvent({
        type: 'chat.state',
        chatId: 'chat_md',
        hostId: row.hostId,
        chatStatus: {
          state: 'paused',
          since: 0,
          limit: {
            scope: 'unknown',
            message: '',
            next: 'resume_at_reset',
            resumeAt: at,
            resetsAt: at,
            ...b,
          },
        },
        folder: row.folder,
        lastUpdated: Date.now(),
        lastActivityAt: Date.now(),
        permissionMode: 'bypassPermissions',
      });
    },
    { block, ms: msFromNow },
  );
}

test.describe('the limit bubble', () => {
  test('names the pool that RAN OUT, never the overflow that failed to cover it', async ({
    page,
  }) => {
    await page.goto(HARNESS);
    await park(page, {
      scope: 'session',
      accountLabel: 'Default',
      overageBlocked: true,
      overageReason: 'org_level_disabled_until',
    });

    const bubble = page.getByTestId('rate-limit-bar');
    await expect(page.getByTestId('rate-limit-headline')).toHaveText(
      'Session limit · every account',
    );
    // The headline that started this. It must not come back.
    await expect(bubble).not.toContainText(/extra usage limit/i);
  });

  test('sits in the transcript under the last message, not in the chrome above it', async ({
    page,
  }) => {
    await page.goto(HARNESS);
    await park(page, { scope: 'session' });
    await expect(page.getByTestId('rate-limit-bar')).toBeVisible();

    const inStream = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="rate-limit-bar"]');
      const stream = document.querySelector('[data-testid="chat-stream"]');
      return {
        inside: !!(el && stream && stream.contains(el)),
        last: !!(el && el.parentElement && el.parentElement.lastElementChild === el),
      };
    });
    expect(inStream.inside).toBe(true);
    expect(inStream.last).toBe(true);
  });

  test('counts down in the corner without anything else changing', async ({ page }) => {
    await page.goto(HARNESS);
    // 125s reads as "2 min"; thirty seconds later it must read "1 min". Nothing
    // else touches the store in between, so only the component's own clock can
    // move it.
    await park(page, { scope: 'session' }, 125_000);

    const countdown = page.getByTestId('rate-limit-countdown');
    await expect(countdown).toContainText('Resets in 2 min');
    await expect(countdown).toContainText('Resets in 1 min', { timeout: 40_000 });
  });

  test('is full width, text is at least 14px, and offers no Continue, Retry or behaviour choice', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await page.goto(HARNESS);
    await park(page, { scope: 'session' });
    const card = page.locator('[data-testid="rate-limit-bar"] .content');
    await expect(card).toBeVisible();
    const stream = (await page.getByTestId('chat-stream').boundingBox())!;
    const box = (await card.boundingBox())!;
    expect(box.width).toBeGreaterThan(stream.width * 0.8);
    const small = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="rate-limit-bar"] *')]
        .filter(
          (el) =>
            el.childNodes.length &&
            [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()),
        )
        .map((el) => parseFloat(getComputedStyle(el).fontSize))
        .filter((px) => px < 14),
    );
    expect(small).toEqual([]);
    for (const id of [
      'rate-limit-send',
      'rate-limit-retry-icon',
      'rate-limit-behaviour',
      'rate-limit-change-model',
    ]) {
      await expect(page.getByTestId(id)).toHaveCount(0);
    }
    await page.screenshot({ path: process.env['LIMIT_SHOT'] ?? 'test-results/limit-card.png' });
  });

  test('is one state: the notices under the card are not drawn', async ({ page }) => {
    await page.goto(HARNESS);
    await page.evaluate(() => {
      const w = window as unknown as {
        __store: { getState: () => { applyEvent: (e: unknown) => void } };
      };
      w.__store.getState().applyEvent({
        type: 'chat.message',
        chatId: 'chat_md',
        role: 'user',
        content: 'go on then',
        seq: 9000,
      });
      w.__store.getState().applyEvent({
        type: 'chat.error',
        chatId: 'chat_md',
        error: { code: 'sdk_error', message: "You've hit your session limit" },
        seq: 9002,
      });
      w.__store.getState().applyEvent({
        type: 'chat.error',
        chatId: 'chat_md',
        error: { code: 'daemon_unavailable', message: 'Connection to the host was lost.' },
        seq: -1,
      });
    });
    // Before the card is up, the failure is shown and the lost connection is not a line of its own.
    await expect(page.getByTestId('turn-failure')).toHaveCount(1);
    await expect(page.getByTestId('host-connection-lost')).toHaveCount(0);

    await park(page, { scope: 'session' });
    await expect(page.getByTestId('rate-limit-bar')).toBeVisible();
    await expect(page.getByTestId('host-connection-lost')).toHaveCount(0);
    // The bubble's own failure stays (limit-notice-unparked.spec).
    await expect(page.getByTestId('turn-failure')).toHaveCount(1);
  });

  test('Extra usage links out while off, and is not drawn once on', async ({ page }) => {
    await page.goto(HARNESS);
    await park(page, { scope: 'week' });
    await expect(page.getByTestId('rate-limit-extra-usage')).toHaveCount(0);

    await park(page, {
      scope: 'session',
      overageBlocked: true,
      overageReason: 'org_level_disabled_until',
    });
    // A link, not a switch: patch cannot flip an Anthropic account setting.
    await expect(page.getByTestId('rate-limit-extra-usage')).toHaveAttribute('href', /claude\.ai/);
  });
});
