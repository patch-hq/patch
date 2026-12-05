import { test, expect, type Page } from '@playwright/test';

// spec/14 § Messages — a voice reply's words not yet said are grey, after the
// words that were heard. Dev harness, real CSS: no backend.

const CHAT = 'thread_manager';
const CALL = `/app/dev-harness.html?chat=${CHAT}&voice=call`;

async function emit(page: Page, event: unknown): Promise<void> {
  await page.evaluate((ev) => {
    (window as unknown as { __store: { getState(): { applyEvent(e: unknown): void } } }).__store
      .getState()
      .applyEvent(ev);
  }, event);
}

const reply = (page: Page, content: string, unspoken?: string) =>
  emit(page, {
    type: 'chat.message',
    chatId: CHAT,
    role: 'assistant',
    content: `[voice • web] ${content}`,
    ...(unspoken !== undefined ? { unspoken } : {}),
    seq: 9102,
    createdAt: 1_000,
  });

test('words not yet said are grey, turn ink as they are said, and stay grey after a cut', async ({
  page,
}) => {
  await page.goto(CALL);
  const bubble = page.getByTestId('chat-stream').locator('.msg-assistant.voice');
  const grey = bubble.getByTestId('msg-unspoken');
  const ink = (loc: typeof grey) => loc.evaluate((el) => getComputedStyle(el).color);

  // Playing: some said, the rest still to come.
  await reply(page, 'A cloud of', ' gas that makes stars.');
  await expect(bubble).toHaveCount(1);
  await expect(grey).toHaveText('gas that makes stars.');
  await expect(bubble.locator('.content')).toContainText('A cloud of');
  const said = await ink(bubble.locator('.content p').first());
  const unsaid = await ink(grey);
  expect(unsaid).not.toBe(said);
  // Said and unsaid read as one line of text.
  const boxes = await Promise.all([
    bubble.locator('.content p').first().boundingBox(),
    grey.boundingBox(),
  ]);
  expect(Math.abs(boxes[0]!.y - boxes[1]!.y)).toBeLessThan(boxes[0]!.height);

  // More said: the same bubble, the grey part shorter.
  await reply(page, 'A cloud of gas', ' that makes stars.');
  await expect(bubble).toHaveCount(1);
  await expect(grey).toHaveText('that makes stars.');

  // Cut off: what was heard, marked, and the rest stays grey.
  await reply(page, 'A cloud of gas…', ' that makes stars.');
  await expect(bubble.locator('.content')).toContainText('A cloud of gas…');
  await expect(grey).toHaveText('that makes stars.');

  // Said in full: no grey part.
  await reply(page, 'A cloud of gas that makes stars.');
  await expect(grey).toHaveCount(0);
  await expect(bubble.locator('.content')).toHaveText('A cloud of gas that makes stars.');
});

test('a reply with nothing said yet is all grey', async ({ page }) => {
  await page.goto(CALL);
  await reply(page, '', 'Hello there.');
  const bubble = page.getByTestId('chat-stream').locator('.msg-assistant.voice');
  await expect(bubble.getByTestId('msg-unspoken')).toHaveText('Hello there.');
});
