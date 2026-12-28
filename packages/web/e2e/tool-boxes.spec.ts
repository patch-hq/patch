import { test, expect } from '@playwright/test';

// spec/14 § Main chat panel — Tool calls: every tool call is ONE box. An icon
// that is the call's state (tick done, dot working), a plain sentence of what
// happened, where it came from underneath, the time on the right; no chevron.
// The fixture (dev-harness.tsx, chat_boxes) is the mockup's call in
// design/manager-voice-tools.
const HARNESS = '/app/dev-harness.html?chat=chat_boxes';

test.describe('tool boxes', () => {
  test.beforeEach(async ({ page }) => {
    // A plain MCP tool has no app: the lookup the card makes answers "no UI".
    await page.route('**/api/hosts/d1/mcp-app', (route) =>
      route.fulfill({ json: { hasUi: false } }),
    );
  });

  test('the time is hidden until the row is hovered, with a pointer', async ({ page }) => {
    await page.goto(HARNESS);
    const box = page.locator('[data-testid="tool-call"]').first();
    const time = box.getByTestId('tool-time');
    await expect(time).toHaveCSS('opacity', '0');
    await box.getByTestId('tool-call-summary').hover();
    await expect(time).toHaveCSS('opacity', '1');
    await page.mouse.move(0, 0);
    await expect(time).toHaveCSS('opacity', '0');
  });

  test('the hand-off is one collapsed box that opens to both sides', async ({ page }) => {
    await page.goto(HARNESS);
    const row = page.getByTestId('voice-handoff');
    await expect(row.getByTestId('tool-source')).toHaveText(/^Hand-off · answered in 1m 08s$/);
    await expect(row.getByTestId('tool-icon')).toHaveAttribute('data-state', 'done');
    await expect(page.getByTestId('voice-handoff-body')).toHaveCount(0);
    await page.getByTestId('voice-handoff-summary').click();
    await expect(page.getByTestId('voice-handoff-answer')).toContainText('14 chats');
  });
});
