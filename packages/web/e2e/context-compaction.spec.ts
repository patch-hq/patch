import { test, expect } from '@playwright/test';

// Real-browser e2e for spec/14 § Context compression: the compaction boundary
// is one quiet line of transcript furniture that expands to its figures.
// `chat_md` is seeded with an auto compaction in the harness.
const MD = '/app/dev-harness.html?chat=chat_md';

test.describe('context compression', () => {
  test('collapsed it is one line; expanding reveals the figures and closes again', async ({
    page,
  }) => {
    await page.goto(MD);
    const line = page.locator('[data-line-type="compaction"]');
    const main = line.locator('.sl-main');
    await expect(line).toBeVisible();
    await expect(main).toHaveAttribute('aria-expanded', 'false');
    await expect(line).toContainText('Conversation compacted');
    await expect(line).toContainText('168k → 42k tokens');
    await expect(line.locator('.sl-body')).toHaveCount(0);

    await main.click();
    await expect(main).toHaveAttribute('aria-expanded', 'true');
    const detail = line.locator('.sl-body');
    await expect(detail).toBeVisible();
    await expect(detail).toContainText('Automatic');
    await expect(detail).toContainText('168,165');
    await expect(detail).toContainText('42,118');
    await expect(detail).toContainText('3.2s');

    await main.click();
    await expect(main).toHaveAttribute('aria-expanded', 'false');
    await expect(line.locator('.sl-body')).toHaveCount(0);
  });
});
