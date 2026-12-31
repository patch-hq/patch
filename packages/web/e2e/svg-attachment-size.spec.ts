import { test, expect } from '@playwright/test';

// An SVG with only a viewBox has no size of its own, so its button shrank to nothing around it.
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400"><rect width="800" height="400" fill="#789"/></svg>`;

test('an attached SVG with no size of its own fills its thumbnail', async ({ page }) => {
  await page.route('**/api/chats/*/attachment/**', (route) =>
    route.fulfill({ status: 200, contentType: 'image/svg+xml', body: svg }),
  );
  await page.goto('/app/dev-harness.html?chat=chat_scroll');
  await page.waitForFunction(() => (window as any).__store !== undefined);
  await page.evaluate(() => {
    (window as any).__store.getState().applyEvent({
      type: 'chat.message',
      chatId: 'chat_scroll',
      role: 'user',
      content: 'plan',
      seq: 99001,
      createdAt: Date.now(),
      attachments: [{ id: 'a9', name: 'plan.svg', mimeType: 'image/svg+xml', kind: 'image' }],
    });
  });
  const image = page.locator('.msg-attachment-img');
  await expect.poll(async () => (await image.boundingBox())?.width).toBeGreaterThan(250);
  expect((await image.boundingBox())!.height).toBeGreaterThan(100);
});
