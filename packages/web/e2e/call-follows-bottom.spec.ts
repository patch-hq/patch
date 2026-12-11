import { test, expect, type Page } from '@playwright/test';

// spec/14 § Main chat panel — Scroll position: while a call is on in the chat,
// the transcript follows its live turns. A call starting re-pins to the bottom,
// a spoken turn GROWING IN PLACE (a height change, no new item) stays pinned,
// and scrolling up stops following and shows the jump button labelled "new".

const CHAT = 'chat_scroll';

test.use({ viewport: { width: 900, height: 600 } });

async function emit(page: Page, event: unknown): Promise<void> {
  await page.evaluate((ev) => {
    (window as unknown as { __store: { getState(): { applyEvent(e: unknown): void } } }).__store
      .getState()
      .applyEvent(ev);
  }, event);
}

const words = (n: number): string => Array.from({ length: n }, (_v, i) => `word${i}`).join(' ');

test('a call re-pins the chat and follows a turn growing in place; scrolling up stops it', async ({
  page,
}) => {
  await page.goto(`/app/dev-harness.html?chat=${CHAT}`);
  const stream = page.locator('.chat-stream');
  const gap = () => stream.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  await expect.poll(gap, { timeout: 4000 }).toBeLessThan(2);

  // Reading history: scrolled up, the jump button is showing.
  await stream.hover();
  await page.mouse.wheel(0, -1500);
  await expect(page.getByTestId('scroll-to-bottom')).toBeVisible();
  expect(await gap()).toBeGreaterThan(200);

  // The call starts: back at the bottom, no button.
  await page.evaluate(() => {
    const w = window as unknown as {
      __voiceStore: { getState(): { applyCallRecord(r: object, surfaceId: string): void } };
    };
    w.__voiceStore.getState().applyCallRecord(
      {
        callId: 'scroll-call',
        kind: 'agent',
        chatId: 'chat_scroll',
        state: 'live',
        surfaceId: 'harness-self',
        surfaceKind: 'web',
        sessionId: null,
        startedAt: Date.now(),
        rev: 1,
      },
      'harness-self',
    );
  });
  await expect.poll(gap, { timeout: 4000 }).toBeLessThan(2);
  await expect(page.getByTestId('scroll-to-bottom')).toHaveCount(0);

  const spoken = (content: string, seq: number) =>
    emit(page, {
      type: 'chat.message',
      chatId: CHAT,
      role: 'user',
      content: `[voice • web] ${content}`,
      seq,
      createdAt: 1_000,
    });

  // A new turn, then the SAME turn growing taller in place: still pinned.
  await spoken('hello', 9101);
  await expect.poll(gap).toBeLessThan(2);
  for (const n of [20, 60, 120]) {
    await spoken(words(n), 9101);
    await expect(page.locator('[data-seq="9101"]')).toContainText(`word${n - 1}`);
    await expect.poll(gap).toBeLessThan(2);
  }

  // Scrolling up stops following; the button says "new" and tapping re-pins.
  await stream.hover();
  await page.mouse.wheel(0, -600);
  await spoken(words(200), 9101);
  await expect(page.getByTestId('scroll-to-bottom')).toContainText('new');
  expect(await gap()).toBeGreaterThan(100);
  await page.getByTestId('scroll-to-bottom').click();
  await expect.poll(gap).toBeLessThan(2);
  await spoken(words(260), 9101);
  await expect.poll(gap).toBeLessThan(2);
});
