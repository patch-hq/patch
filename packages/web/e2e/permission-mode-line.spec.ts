import { test, expect } from '@playwright/test';

// spec/02 § Permission mode, spec/14 § System lines — where the chat's permission
// mode changed, drawn in the transcript as one quiet line between the turns it
// separates.
const LINE = '[data-line-type="approval_mode"]';

test.describe('permission-mode change line', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/app/dev-harness.html?chat=chat_perm_mode');
    await expect(page.locator(LINE)).toBeVisible();
  });

  test('names the mode with the mode control’s label', async ({ page }) => {
    await expect(page.locator(LINE)).toHaveText('Approval mode set to Allow edits');
  });

  test('sits between the turn before it and the turn after it', async ({ page }) => {
    const line = await page.locator(LINE).boundingBox();
    const before = await page.getByText('No UK spares exist for it.').boundingBox();
    const after = await page.getByText('try the repair cafés then').boundingBox();
    expect(before!.y + before!.height).toBeLessThanOrEqual(line!.y);
    expect(line!.y + line!.height).toBeLessThanOrEqual(after!.y);
  });

  test('is quiet: smaller than the reply, no panel fill, nothing to press', async ({ page }) => {
    const line = page.locator(LINE);
    const style = await line.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { size: parseFloat(cs.fontSize), bg: cs.backgroundColor };
    });
    const prose = await page
      .locator('.msg-assistant .content')
      .first()
      .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(style.size).toBeLessThan(prose);
    expect(style.bg).toBe('rgba(0, 0, 0, 0)');
    await expect(line.locator('button')).toHaveCount(0);
  });
});

// spec/02 § Permission mode's plan-mode exception — Claude Code landing a chat
// on `plan` itself is not an error: it is the same line, naming who made the change.
test.describe('an automatic (Claude Code) permission-mode change', () => {
  test('reads as an info line, not an error — and names Claude Code', async ({ page }) => {
    await page.goto('/app/dev-harness.html?chat=chat_perm_mode_auto');
    const line = page.locator(LINE);
    await expect(line).toContainText('Approval mode set to Plan');
    await expect(line).toContainText('by Claude Code');
    await expect(line).not.toHaveClass(/bad/);
    await expect(page.locator('.chat-error, [data-testid="chat-error"]')).toHaveCount(0);
  });
});
