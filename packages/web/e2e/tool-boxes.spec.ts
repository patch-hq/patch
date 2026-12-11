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

  test('a done call is a white box: tick, sentence, source underneath, time on the right', async ({
    page,
  }) => {
    await page.goto(HARNESS);
    const box = page.locator('[data-testid="tool-call"]').first();
    await expect(box).toHaveAttribute('data-state', 'done');
    await expect(box.locator('[data-testid="tool-icon"] svg')).toBeVisible();
    await expect(box.locator('.tool-summary-text')).toHaveText('Used light turn on');
    await expect(box.getByTestId('tool-source')).toHaveText('Home Assistant');
    await expect(box.getByTestId('tool-time')).toHaveText(/^\d\d:\d\d$/);
    const [text, time, src] = await Promise.all([
      box.locator('.tool-summary-text').boundingBox(),
      box.getByTestId('tool-time').boundingBox(),
      box.getByTestId('tool-source').boundingBox(),
    ]);
    expect(src!.y).toBeGreaterThan(text!.y);
    expect(time!.x).toBeGreaterThan(text!.x + 100);
    expect(await box.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
      'rgb(255, 255, 255)',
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

  test('a working call shows an orange dot and its clock', async ({ page }) => {
    await page.goto(HARNESS);
    const working = page.locator('[data-testid="tool-call"][data-state="working"]');
    await expect(working).toHaveCount(1);
    await expect(working.getByTestId('tool-running-turn')).toHaveText(/^\d+:\d{2}$/);
    await expect(working.locator('.tool-icon-dot')).toBeVisible();
  });

  test('no tiny chevron or arrow speck on any box', async ({ page }) => {
    await page.goto(HARNESS);
    await expect(page.locator('.tool-chevron, .ho-chev, .delegate-chevron')).toHaveCount(0);
    const text = await page.locator('[data-testid="chat-stream"]').innerText();
    expect(text).not.toMatch(/[▸▾→]/);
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

  test('the phone mark sits right of the user bubbles and fonts are sensible', async ({ page }) => {
    await page.goto(HARNESS);
    const user = page.locator('.msg-user').first();
    const mark = user.locator('[data-testid="msg-voice"]');
    const [m, c] = await Promise.all([
      mark.boundingBox(),
      user.locator('[data-testid="msg-content"]').boundingBox(),
    ]);
    expect(m!.x).toBeGreaterThanOrEqual(c!.x + c!.width);
    const sizes = await page.evaluate(() => {
      const px = (sel: string) =>
        parseFloat(getComputedStyle(document.querySelector(sel)!).fontSize);
      return {
        sentence: px('.tool-call .tool-summary-text'),
        source: px('.tool-call .tool-source'),
      };
    });
    expect(sizes.sentence).toBeGreaterThanOrEqual(16);
    expect(sizes.source).toBeGreaterThanOrEqual(14);
  });
});
