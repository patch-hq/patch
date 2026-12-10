import { test, expect } from '@playwright/test';
import { groups, openInNewTab, splitRight } from './support/layout';

// Five groups side by side stay usable: each keeps a tab row and content, none collapses,
// and the whole layout survives a reload.

test.use({ viewport: { width: 2400, height: 900 } });

test('five groups lay out side by side and survive a reload', async ({ page }) => {
  await page.goto('/app/dev-harness.html?chat=chat_bus');
  const rows = await page
    .locator('[data-testid^="chat-row-chat_"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!));
  for (const row of rows.filter((id) => id !== 'chat-row-chat_bus').slice(0, 4)) {
    await openInNewTab(page, row);
    await splitRight(page);
  }
  await expect(groups(page)).toHaveCount(5);

  const boxes = await groups(page).evaluateAll((els) =>
    els.map((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.x, w: b.width, h: b.height };
    }),
  );
  for (const [i, b] of boxes.entries()) {
    expect(b.w, `group ${i} width`).toBeGreaterThan(200);
    expect(b.h, `group ${i} height`).toBeGreaterThan(300);
    if (i > 0) expect(b.x).toBeGreaterThanOrEqual(boxes[i - 1]!.x + boxes[i - 1]!.w - 1);
  }
  await expect(page.locator('.pane-divider')).toHaveCount(4);

  await page.reload();
  await expect(groups(page)).toHaveCount(5);
});
