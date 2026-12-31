import { expect, test, type Page } from '@playwright/test';

// spec/14 § Previews — what jsdom cannot show: the keys and arrows drive a real page, and the controls
// stay on screen and clear of the preview at any width.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function openFirst(page: Page): Promise<void> {
  await page.route('**/api/chats/*/artifact/*', (route) =>
    route.request().url().includes('doc-page')
      ? route.fulfill({ contentType: 'text/html', body: '<h1>Kitchen quote</h1>' })
      : route.fulfill({ contentType: 'image/png', body: PNG }),
  );
  await page.goto('/app/dev-harness.html?chat=chat_previews');
  await page.getByTestId('view-file-image').click();
}

test('the arrow keys and side arrows go through every picture and file in the chat', async ({
  page,
}) => {
  await openFirst(page);
  const name = page.getByTestId('lightbox-name');
  await expect(name).toHaveText('kitchen.png');
  await expect(page.getByTestId('lightbox-pos')).toHaveText('1 of 3');
  await expect(page.getByTestId('lightbox-prev')).toBeDisabled();

  await page.keyboard.press('ArrowRight');
  await expect(name).toHaveText('kitchen-quote.docx');
  await expect(
    page.frameLocator('[data-testid="lightbox-frame"]').getByText('Kitchen quote'),
  ).toBeVisible();

  await page.getByTestId('lightbox-next').click();
  await expect(name).toHaveText('floor-plan.pdf');
  await expect(page.getByTestId('lightbox-open-pdf')).toBeVisible();
  await expect(page.getByTestId('lightbox-next')).toBeDisabled();

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('image-lightbox')).toHaveCount(0);
});

test('a document opens from its card, among the same set', async ({ page }) => {
  await openFirst(page);
  await page.keyboard.press('Escape');
  await page.getByTestId('view-file-full-screen').click();
  await expect(page.getByTestId('lightbox-pos')).toHaveText('2 of 3');
});

for (const width of [390, 1280]) {
  test(`the controls are on screen and clear of a document at ${width}px`, async ({ page }) => {
    await openFirst(page);
    await page.setViewportSize({ width, height: 800 });
    await page.keyboard.press('ArrowRight');
    const doc = (await page.locator('.lightbox-page').boundingBox())!;
    for (const id of ['name', 'close', 'open', 'download', 'prev', 'next', 'pos']) {
      const box = (await page.getByTestId(`lightbox-${id}`).boundingBox())!;
      expect(box.x, id).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, id).toBeLessThanOrEqual(width);
      const clear =
        box.x + box.width <= doc.x ||
        box.x >= doc.x + doc.width ||
        box.y + box.height <= doc.y ||
        box.y >= doc.y + doc.height;
      expect(clear, id).toBe(true);
    }
  });
}
