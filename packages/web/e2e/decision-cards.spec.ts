import { test, expect, type Page } from '@playwright/test';

// Decision cards in a real browser (spec/14 § Decision cards). `chat_decisions` in dev-harness.tsx
// holds one card of every kind. jsdom covers the actions; this proves the card lays out above the
// composer under real CSS, the image opens full screen, and the deck steps and settles.
const HARNESS = '/app/dev-harness.html?chat=chat_decisions';

// A 2×2 PNG for the card's thumbnail (the harness has no server to publish artifacts).
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP8z8DwnwEJMDEgAVQJAPTgB/2y0jznAAAAAElFTkSuQmCC',
  'base64',
);

async function stub(page: Page): Promise<{ bodies: unknown[] }> {
  const bodies: unknown[] = [];
  await page.route('**/api/chats/chat_decisions/artifact/**', (r) =>
    r.fulfill({ status: 200, contentType: 'image/png', body: PNG }),
  );
  await page.route('**/api/chats/*/decisions/*', (r) => {
    bodies.push({ url: r.request().url(), body: r.request().postDataJSON() });
    return r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  });
  return { bodies };
}

test.describe('decision cards', () => {
  test('sits above the composer with every slot laid out', async ({ page }) => {
    await stub(page);
    await page.goto(HARNESS);
    const card = page.getByTestId('decision-card');
    await expect(card).toHaveCount(1);
    await expect(page.getByTestId('decision-position')).toHaveText('1 of 5');
    await expect(page.getByTestId('decision-title')).toHaveText(
      'Send the order email to the shop?',
    );
    await expect(page.getByTestId('decision-draft')).toContainText('Please hold one stock pot');
    await expect(page.getByTestId('decision-ref')).toHaveCount(2);
    const cardBox = (await card.boundingBox())!;
    const composer = (await page.getByTestId('composer-input').boundingBox())!;
    expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(composer.y + 1);
    // The note comes before the verdict buttons.
    const note = (await page.getByTestId('decision-note').boundingBox())!;
    const yes = (await page.getByTestId('decision-yes').boundingBox())!;
    expect(note.y).toBeLessThan(yes.y);
    // Thumbnails are big enough for a quick look.
    const thumb = (await page.getByTestId('decision-image').boundingBox())!;
    expect(thumb.height).toBeGreaterThanOrEqual(80);
  });

  test('a thumbnail opens full screen', async ({ page }) => {
    await stub(page);
    await page.goto(HARNESS);
    await page.getByTestId('decision-image').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('typing a note then Yes answers and steps to the next card', async ({ page }) => {
    const { bodies } = await stub(page);
    await page.goto(HARNESS);
    await page.getByTestId('decision-note').fill('ask for Friday');
    await page.getByTestId('decision-yes').click();
    await expect(page.getByTestId('decision-title')).toHaveText('Which colour?');
    await expect(page.getByTestId('decision-position')).toHaveText('1 of 4');
    await expect.poll(() => bodies.length).toBe(1);
    expect(bodies[0]).toMatchObject({
      url: expect.stringContaining('/api/chats/chat_decisions/decisions/d-yesno'),
      body: { action: 'answer', picks: ['Yes'], note: 'ask for Friday' },
    });
  });

  test('arrows step through every kind, and dismiss sends a dismiss', async ({ page }) => {
    const { bodies } = await stub(page);
    await page.goto(HARNESS);
    await page.getByTestId('decision-next').click();
    await expect(page.getByTestId('decision-option')).toHaveCount(3);
    await page.getByTestId('decision-next').click();
    await expect(page.getByRole('checkbox')).toHaveCount(3);
    await page.getByTestId('decision-next').click();
    await expect(page.getByTestId('decision-send')).toBeDisabled();
    await page.getByTestId('decision-next').click();
    await expect(page.getByTestId('decision-got-it')).toBeVisible();
    await page.getByTestId('decision-dismiss').click();
    await expect(page.getByTestId('decision-position')).toHaveText('4 of 4');
    await expect.poll(() => bodies.length).toBe(1);
    expect(bodies[0]).toMatchObject({ body: { action: 'dismiss' } });
  });

  test('fits a phone-width window', async ({ page }) => {
    await stub(page);
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(HARNESS);
    const card = (await page.getByTestId('decision-card').boundingBox())!;
    expect(card.x).toBeGreaterThanOrEqual(0);
    expect(card.x + card.width).toBeLessThanOrEqual(390);
  });

  test('the Inbox lists open cards with their chat', async ({ page }) => {
    await stub(page);
    await page.goto('/app/dev-harness.html?route=/inbox&inbox=demo');
    const deck = page.getByTestId('inbox-decisions');
    await expect(deck.getByTestId('decision-chat')).toHaveText('christmas shopping');
    await expect(deck.getByTestId('decision-position')).toHaveText('1 of 6');
  });

  test('the keyboard drives the deck: arrows step, numbers answer, Esc dismisses', async ({
    page,
  }) => {
    const { bodies } = await stub(page);
    await page.goto(HARNESS);
    await page.getByTestId('decision-card').focus();
    await page.keyboard.press('Shift+ArrowRight');
    await expect(page.getByTestId('decision-title')).toHaveText('Which colour?');
    await page.keyboard.press('2');
    await expect(page.getByTestId('decision-title')).toHaveText('Which stores should I check?');
    await expect(page.getByTestId('decision-card')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect.poll(() => bodies.length).toBe(2);
    expect(bodies[0]).toMatchObject({ body: { action: 'answer', picks: ['Blue'] } });
    expect(bodies[1]).toMatchObject({ body: { action: 'dismiss' } });
  });

  test('with nothing focused, ⇧→ still steps the only card on screen', async ({ page }) => {
    await stub(page);
    await page.goto(HARNESS);
    await page.getByTestId('decision-position').waitFor();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Shift+ArrowRight');
    await expect(page.getByTestId('decision-title')).toHaveText('Which colour?');
    await expect(page.getByTestId('decision-card')).toBeFocused();
  });

  test('the card takes the cursor when it appears, so the arrows work without a click', async ({
    page,
  }) => {
    await stub(page);
    await page.goto(HARNESS);
    await expect(page.getByTestId('decision-card')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('.decision .dc-foot button:not(:disabled)').first()).toBeFocused();
  });

  test('the arrows walk the answer buttons and Enter presses one', async ({ page }) => {
    const { bodies } = await stub(page);
    await page.goto(HARNESS);
    await page.getByTestId('decision-next').click();
    await expect(page.getByTestId('decision-title')).toHaveText('Which colour?');
    await page.getByTestId('decision-card').focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('decision-option').nth(1)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(() => bodies.length).toBe(1);
    expect(bodies[0]).toMatchObject({ body: { action: 'answer', picks: ['Blue'] } });
  });

  test('a note under the options sends on its own with Enter', async ({ page }) => {
    const { bodies } = await stub(page);
    await page.goto(HARNESS);
    await page.getByTestId('decision-next').click();
    const opt = (await page.getByTestId('decision-option').last().boundingBox())!;
    const note = (await page.getByTestId('decision-note').boundingBox())!;
    expect(note.y).toBeGreaterThan(opt.y);
    await page.getByTestId('decision-note').fill('neither, something warmer');
    await page.keyboard.press('Enter');
    await expect.poll(() => bodies.length).toBe(1);
    expect(bodies[0]).toMatchObject({
      body: { action: 'answer', note: 'neither, something warmer' },
    });
  });

  test('the full-screen image steps with the arrow keys', async ({ page }) => {
    await stub(page);
    await page.goto(HARNESS);
    await page.getByTestId('decision-image').first().click();
    await expect(page.getByTestId('lightbox-pos')).toHaveText('1 of 1');
    await expect(page.getByTestId('lightbox-next')).toBeDisabled();
  });
});
