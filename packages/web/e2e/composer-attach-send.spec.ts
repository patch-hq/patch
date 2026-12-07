import { test, expect, type Page } from '@playwright/test';

// Pad chat-screen-fixes 02 (attachment chips) and 09 (send button).
const HARNESS = '/app/dev-harness.html?chat=chat_md&ws=fake';

async function attachPng(page: Page, name: string): Promise<void> {
  const dataUrl = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 40;
    c.height = 30;
    return c.toDataURL('image/png');
  });
  await page.setInputFiles('[data-testid="composer-file-input"]', {
    name,
    mimeType: 'image/png',
    buffer: Buffer.from(dataUrl.split(',')[1]!, 'base64'),
  });
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test.describe(`composer at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test('a failed attachment stacks name over status, with a bordered Retry', async ({ page }) => {
      await page.route('**/api/chats/*/attachment', (route) =>
        route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' }),
      );
      await page.goto(HARNESS);
      await attachPng(page, 'a-rather-long-screenshot-name-2026-12-06.png');
      const chip = page.locator('.composer-attachment.failed');
      await expect(chip).toBeVisible();
      const name = chip.locator('.att-name');
      const status = chip.getByTestId('composer-attachment-not-uploaded');
      const retry = chip.getByTestId('composer-attachment-retry');
      const [n, s] = [(await name.boundingBox())!, (await status.boundingBox())!];
      expect(s.y).toBeGreaterThanOrEqual(n.y + n.height - 1);
      expect(Math.abs(s.x - n.x)).toBeLessThan(2);
      expect(await retry.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('1px');
      const [c, row] = [
        (await chip.boundingBox())!,
        (await page.getByTestId('composer-attachments').boundingBox())!,
      ];
      if (viewport.width < 640) expect(c.width).toBeGreaterThanOrEqual(row.width - 2);
      else expect(c.width).toBeLessThanOrEqual(281);
    });

    test('send is a borderless pale grey when empty and green once there is text', async ({
      page,
    }) => {
      await page.goto(HARNESS);
      const send = page.getByTestId('send-btn');
      const style = () =>
        send.evaluate((el) => {
          const cs = getComputedStyle(el);
          return { border: cs.borderTopColor, bg: cs.backgroundColor };
        });
      await expect(send).toBeDisabled();
      const empty = await style();
      expect(empty.border).toBe('rgba(0, 0, 0, 0)');
      await page.getByTestId('composer-input').fill('hello');
      await expect(send).toBeEnabled();
      const filled = await style();
      expect(filled.bg).not.toBe(empty.bg);
      expect(filled.border).not.toBe('rgba(0, 0, 0, 0)');
    });
  });
}
