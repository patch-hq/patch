import { test, expect } from '@playwright/test';
import type { WireEvent } from '@patch/wire';

// spec/14 § Messages — the copy button in a message's hover strip.
const HARNESS = '/app/dev-harness.html?chat=chat_bus';

test('hovering a message reveals a copy button that copies its text', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(HARNESS);
  await page.evaluate(
    (e) => {
      (
        window as unknown as {
          __store: { getState: () => { applyEvent: (ev: Record<string, unknown>) => void } };
        }
      ).__store
        .getState()
        .applyEvent(e);
    },
    {
      type: 'chat.message',
      chatId: 'chat_bus',
      role: 'assistant',
      content: 'copy me please',
      seq: 2,
    } as unknown as WireEvent,
  );

  const msg = page.getByTestId('msg').last();
  const button = msg.getByTestId('msg-copy-trigger');
  // The copy button lives in the message's hover strip, which is hidden at rest.
  const strip = msg.getByTestId('msg-meta');
  await expect(strip).toHaveCSS('opacity', '0');
  await msg.locator('.content').hover();
  await expect(strip).toHaveCSS('opacity', '1');
  await button.click();
  await expect(button).toHaveAttribute('data-state', 'copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('copy me please');
});

test('selecting a message to copy it leaves the meta strip out', async ({ page }) => {
  await page.goto(HARNESS);
  await page.evaluate(
    (e) => {
      (
        window as unknown as {
          __store: { getState: () => { applyEvent: (ev: Record<string, unknown>) => void } };
        }
      ).__store
        .getState()
        .applyEvent(e);
    },
    {
      type: 'chat.message',
      chatId: 'chat_bus',
      role: 'assistant',
      content: 'here is the answer',
      seq: 3,
      createdAt: new Date('2024-03-01T14:32:00Z').getTime(),
    } as unknown as WireEvent,
  );

  const msg = page.getByTestId('msg').filter({ hasText: 'here is the answer' });
  await msg.locator('.content').hover();
  const metaLines = (await msg.getByTestId('msg-meta').innerText())
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  expect(metaLines.length).toBeGreaterThan(0);

  const selected = await msg.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    return sel.toString();
  });
  expect(selected).toContain('here is the answer');
  for (const line of metaLines) expect(selected).not.toContain(line);
});
