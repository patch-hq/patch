import { test, expect, type Page } from '@playwright/test';

const HARNESS = '/app/dev-harness.html?chat=chat_todo';

/** The dock arrives folded; opening it is one click. */
async function open(page: Page): Promise<void> {
  await page.goto(HARNESS);
  await page.getByTestId('decision-fold').click();
}

async function stub(page: Page): Promise<{ bodies: unknown[] }> {
  const bodies: unknown[] = [];
  await page.route('**/api/chats/*/decisions/*', (r) => {
    bodies.push({ url: r.request().url(), body: r.request().postDataJSON() });
    return r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  });
  return { bodies };
}

test.describe('to-do card', () => {
  test('lists the items above the composer, ticked ones marked', async ({ page }) => {
    await stub(page);
    await open(page);
    await expect(page.getByTestId('decision-title')).toHaveText('Things only you can do');
    await expect(page.getByTestId('decision-item')).toHaveCount(3);
    const card = (await page.getByTestId('decision-card').boundingBox())!;
    const composer = (await page.getByTestId('composer-input').boundingBox())!;
    expect(card.y + card.height).toBeLessThanOrEqual(composer.y + 1);
    // Its items are how it is settled, so it has no answers to press; the composer takes a note.
    await expect(page.getByTestId('decision-answers')).toHaveCount(0);
    await expect(page.getByTestId('composer-input')).toHaveAttribute('placeholder', 'Add a note');
  });

  test('ticking an item sends a tick for that item and leaves the card open', async ({ page }) => {
    const { bodies } = await stub(page);
    await open(page);
    await page.getByTestId('decision-item-tick').nth(1).click();
    await expect.poll(() => bodies.length).toBe(1);
    expect(bodies[0]).toMatchObject({
      url: expect.stringContaining('/api/chats/chat_todo/decisions/d-todo'),
      body: { action: 'tick', item: 'i2' },
    });
    await expect(page.getByTestId('decision-card')).toHaveCount(1);
  });
});
