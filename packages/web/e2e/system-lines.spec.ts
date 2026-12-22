import { test, expect } from '@playwright/test';

// spec/14 § System lines — one chat holding every kind of transcript line, drawn
// in the one style of design/system-lines/system-lines.html. `chat_furniture` is
// seeded in the harness through the real reducer.
const HARNESS = '/app/dev-harness.html?chat=chat_furniture';

const TYPES = [
  'compaction',
  'approval_mode',
  'host_offline',
  'goal',
  'call',
  'session_gone',
  'provider_switch',
  'linked_chat',
  'account_switch',
  'background_task',
  'agent_returned',
  'note',
  'notice',
];

test.describe('system lines', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(HARNESS);
    await expect(page.locator('.sysline-group').first()).toBeVisible();
  });

  test('every line type is on screen', async ({ page }) => {
    for (const type of TYPES) {
      await expect(page.locator(`[data-line-type="${type}"]`).first(), type).toBeVisible();
    }
    // A job's trigger is no system line: it is the collapsed "Automatic" row (spec/14 § Messages not from you).
    await expect(page.getByTestId('inbound-row').first()).toBeVisible();
    await expect(page.locator('[data-line-type="session_gone"] .sl-action')).toHaveText(
      'Start a linked chat',
    );
  });

  test('consecutive lines are one group with 4px between and 16px around', async ({ page }) => {
    const group = page.locator('.sysline-group').first();
    const style = await group.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { gap: cs.rowGap, top: cs.marginTop, bottom: cs.marginBottom };
    });
    expect(style).toEqual({ gap: '4px', top: '16px', bottom: '16px' });
    // The first group is the run between the two assistant replies.
    expect(await group.locator('.sysline').count()).toBe(3);
  });

  test('lines are 15px text with 17px icons, and the tone sits on icon and label only', async ({
    page,
  }) => {
    // A line with a tone: a legacy goal line is drawn quiet now that goal events have their own card.
    const line = page.locator('.sysline.ok, .sysline.bad').last();
    const size = await line.evaluate((el) => getComputedStyle(el).fontSize);
    expect(size).toBe('15px');
    const icon = await line.locator('svg').first().boundingBox();
    expect(Math.round(icon!.width)).toBe(17);
    const ink = await line.locator('.sl-label').evaluate((el) => getComputedStyle(el).color);
    const quiet = await page
      .locator('[data-line-type="notice"] .sl-label')
      .evaluate((el) => getComputedStyle(el).color);
    expect(ink).not.toBe(quiet);
    const edge = await line.evaluate((el) => getComputedStyle(el).borderLeftWidth);
    expect(edge).toBe('0px');
  });

  test('a line with a body opens and closes on its chevron, and only then', async ({ page }) => {
    const appeal = page.locator('[data-line-type="goal"]').first();
    await expect(page.locator('[data-line-type="notice"] .sl-chev')).toHaveCount(0);
    await expect(appeal.locator('.sl-chev')).toHaveCount(1);
    await appeal.locator('button.sl-main').click();
    await expect(appeal.getByTestId('system-line-body')).toContainText('CI is still red.');
    await appeal.locator('button.sl-main').click();
    await expect(appeal.getByTestId('system-line-body')).toHaveCount(0);
  });
});
