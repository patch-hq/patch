import { test, expect } from '@playwright/test';
import { groups, newGroup, settleInitialFocus, shownByGroup } from './support/layout';

// Five groups side by side stay usable: each keeps a tab row and content, none collapses,
// New group always adds a box (each empty group is its own draft), and the layout survives
// a reload.

test.use({ viewport: { width: 2400, height: 900 } });

test('five groups lay out side by side and survive a reload', async ({ page }) => {
  await page.goto('/app/dev-harness.html?chat=chat_bus');
  for (let i = 0; i < 4; i++) await newGroup(page);
  await expect(groups(page)).toHaveCount(5);
  expect(await shownByGroup(page)).toEqual([
    'chat:chat_bus',
    'newChat',
    'newChat',
    'newChat',
    'newChat',
  ]);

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
  await expect(page.getByTestId('new-group')).toHaveCount(1);

  await page.reload();
  await expect(groups(page)).toHaveCount(5);
});

test('filling an empty group with a chat leaves the others empty', async ({ page }) => {
  await page.goto('/app/dev-harness.html?chat=chat_bus');
  await settleInitialFocus(page);
  await newGroup(page);
  await newGroup(page);
  await page.getByTestId('chat-row-chat_md').click();
  expect(await shownByGroup(page)).toEqual(['chat:chat_bus', 'newChat', 'chat:chat_md']);
});
