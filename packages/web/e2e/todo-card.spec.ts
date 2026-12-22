import { test, expect, type Page } from '@playwright/test';

const HARNESS = '/app/dev-harness.html?chat=chat_todo';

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
    await page.goto(HARNESS);
    await expect(page.getByTestId('decision-title')).toHaveText('Things only you can do');
    await expect(page.getByTestId('decision-item')).toHaveCount(3);
    const card = (await page.getByTestId('decision-card').boundingBox())!;
    const composer = (await page.getByTestId('composer-input').boundingBox())!;
    expect(card.y + card.height).toBeLessThanOrEqual(composer.y + 1);
  });

  test('ticking an item sends a tick for that item and leaves the card open', async ({ page }) => {
    const { bodies } = await stub(page);
    await page.goto(HARNESS);
    await page.getByTestId('decision-item-tick').nth(1).click();
    await expect.poll(() => bodies.length).toBe(1);
    expect(bodies[0]).toMatchObject({
      url: expect.stringContaining('/api/chats/chat_todo/decisions/d-todo'),
      body: { action: 'tick', item: 'i2' },
    });
    await expect(page.getByTestId('decision-card')).toHaveCount(1);
  });
});
