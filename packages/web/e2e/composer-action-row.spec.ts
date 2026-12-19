import { test, expect, type Page } from '@playwright/test';

// The composer's action row (spec/14 § Composer) is always ONE line: meeting,
// the standing settings (approval mode, model, account, effort) and
// the end group (context ring, stop/send). When the settings' words don't fit
// they drop to icons; the row never wraps and nothing is clipped. Attach and
// sketch live behind the + inside the field, dictate at its right.

const CHAT = '/app/dev-harness.html?chat=chat_bus';

async function oneLine(page: Page): Promise<void> {
  const stop = (await page.getByTestId('stop-btn').boundingBox())!;
  const model = (await page.getByTestId('chat-model').boundingBox())!;
  const mid = (b: { y: number; height: number }): number => b.y + b.height / 2;
  expect(Math.abs(mid(stop) - mid(model))).toBeLessThan(2);
  const row = (await page.locator('.composer-actions').boundingBox())!;
  expect(stop.x + stop.width).toBeLessThanOrEqual(row.x + row.width + 0.5);
}

test('wide: settings read as icon and word on one line', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(CHAT);
  await expect(page.locator('.composer-actions')).not.toHaveClass(/is-compact/);
  await oneLine(page);
  await expect(page.getByTestId('permission-mode')).toHaveText(/Auto/);
});

test('phone: settings drop to icons, still one line, model keeps its short name', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(CHAT);
  await expect(page.locator('.composer-actions')).toHaveClass(/is-compact/);
  await oneLine(page);
  const word = page.getByTestId('permission-mode').locator('.setting-word');
  expect((await word.boundingBox())!.width).toBe(0);
  await expect(page.getByTestId('chat-model')).toHaveText(/Sonnet 4\.6/);
  await expect(page.getByTestId('chat-model')).not.toHaveText(/Claude/);
});

test('narrow phone (320px): still one line, send/stop inside the row', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(CHAT);
  await expect(page.locator('.composer-actions')).toHaveClass(/is-compact/);
  await oneLine(page);
  const field = (await page.getByTestId('composer-input').boundingBox())!;
  const stop = (await page.getByTestId('stop-btn').boundingBox())!;
  expect(stop.x + stop.width).toBeLessThanOrEqual(field.x + field.width + 0.5);
});

test('the + in the field offers a file or image, and a sketch', async ({ page }) => {
  await page.goto(CHAT);
  const input = (await page.getByTestId('composer-input').boundingBox())!;
  const add = (await page.getByTestId('composer-add-btn').boundingBox())!;
  const mic = (await page.getByTestId('voice-note-btn').boundingBox())!;
  expect(add.x).toBeGreaterThanOrEqual(input.x);
  expect(add.x).toBeLessThan(input.x + input.width / 2);
  expect(mic.x).toBeGreaterThan(input.x + input.width / 2);
  await page.getByTestId('composer-add-btn').click();
  await expect(page.getByTestId('add-menu-attach')).toHaveText('File or image');
  await expect(page.getByTestId('add-menu-sketch')).toHaveText('Sketch');
});

test('the + menu opens above the field and does not cover its placeholder', async ({ page }) => {
  await page.goto(CHAT);
  const field = (await page.getByTestId('composer-input').boundingBox())!;
  await page.getByTestId('composer-add-btn').click();
  const menu = (await page.getByTestId('add-menu').boundingBox())!;
  expect(menu.y + menu.height).toBeLessThanOrEqual(field.y + 1);
});

test('the call button is in the chat bar, first of its actions, not in the composer row', async ({
  page,
}) => {
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(CHAT);
    const call = page.getByTestId('call-btn');
    await expect(page.getByTestId('chat-head-actions').getByTestId('call-btn')).toHaveCount(1);
    await expect(page.locator('.composer').getByTestId('call-btn')).toHaveCount(0);
    const first = await page.getByTestId('chat-head-actions').locator('button').first();
    await expect(first).toHaveAttribute('data-testid', 'call-btn');
    const box = (await call.boundingBox())!;
    const head = (await page.getByTestId('chat-head').boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(head.y);
    expect(box.y + box.height).toBeLessThanOrEqual(head.y + head.height);
  }
});

test('phone: +, mic, approval mode and effort are 44px touch targets', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(CHAT);
  for (const id of ['composer-add-btn', 'voice-note-btn', 'permission-mode', 'chat-effort']) {
    const box = (await page.getByTestId(id).boundingBox())!;
    expect(box.width, `${id} width`).toBeGreaterThanOrEqual(44);
    expect(box.height, `${id} height`).toBeGreaterThanOrEqual(44);
  }
  await oneLine(page);
});
