import { test, expect } from '@playwright/test';

const SIZES = [
  ['desktop', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const;

for (const [name, size] of SIZES) {
  test.describe(name, () => {
    test.use({ viewport: size });

    test('a running delegate shows as its own chip and as its card, with its controls', async ({
      page,
    }) => {
      await page.goto('/app/dev-harness.html?chat=chat_delegate');
      // The header's call button leaves a phone little room: one agent may read "1 agent".
      await page.locator('[data-testid=running-chip], [data-testid=running-count-chip]').click();
      await expect(page.getByTestId('running-item')).toHaveCount(1);
      const card = page.locator('[data-delegate="true"]');
      await expect(card).toHaveCount(1);
      await expect(card.getByTestId('tool-source')).toHaveText('Agents · Running');
      for (const id of ['agent-pause', 'agent-stop', 'agent-spin-off']) {
        await expect(card.getByTestId(id)).toBeVisible();
      }
      await page.screenshot({ path: `/tmp/cs-transcript-delegate-${name}.png` });
    });

    test('queued-message actions are fully opaque 36px filled buttons', async ({ page }) => {
      await page.goto('/app/dev-harness.html?chat=chat_queued');
      const icon = page.locator('.queued-icon').first();
      await expect(icon).toBeVisible();
      const m = await icon.evaluate((el) => {
        const cs = getComputedStyle(el);
        return { w: cs.width, h: cs.height, o: cs.opacity, bg: cs.backgroundColor };
      });
      expect(m).toMatchObject({ w: '36px', h: '36px', o: '1' });
      expect(m.bg).not.toBe('rgba(0, 0, 0, 0)');
      await page.screenshot({ path: `/tmp/cs-transcript-queued-${name}.png` });
    });

    test('permission card: keys, outcome, borders and focus ring', async ({ page }) => {
      await page.goto('/app/dev-harness.html?chat=chat_question_styles');
      const waiting = page.locator('[data-testid="permission"]:not([data-resolved])');
      const resolved = page.locator('[data-testid="permission"][data-resolved]');
      const border = (l: typeof waiting) =>
        l.first().evaluate((el) => getComputedStyle(el).borderTopColor);
      const waitingBorder = await border(waiting);
      expect(await border(resolved)).not.toBe(waitingBorder);
      const broken = page.locator('.question-card-broken');
      if ((await broken.count()) > 0) expect(await border(broken)).not.toBe(waitingBorder);
      expect(await waiting.first().evaluate((el) => getComputedStyle(el).outlineStyle)).toBe(
        'none',
      );
      const chips = waiting.first().locator('.kbd-hint');
      await expect(chips).toHaveText(['1', '2', '3']);
      if (name === 'phone') {
        await expect(chips.first()).toBeHidden();
        const btns = waiting.first().locator('.permission-buttons button');
        const w = await btns.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().width));
        expect(new Set(w.map(Math.round)).size).toBe(1);
      } else {
        await expect(chips.first()).toBeVisible();
      }
      const outcome = resolved.first().getByTestId('permission-outcome');
      await expect(outcome).toHaveText('Approved');
      expect(await outcome.evaluate((el) => getComputedStyle(el).textTransform)).toBe('none');
      await page.screenshot({ path: `/tmp/cs-transcript-permission-${name}.png` });
    });

    test('edit card: path left, outlined Open in editor button right', async ({ page }) => {
      await page.goto('/app/dev-harness.html?chat=chat_tools');
      await page.locator('[data-edit="true"] [data-testid="tool-call-summary"]').first().click();
      const head = page.locator('.diff-head').first();
      await expect(head).toBeVisible();
      const btn = head.getByTestId('tool-call-open-diff');
      await expect(btn).toHaveText('Open in editor');
      await expect(btn.locator('svg')).toBeVisible();
      expect(await btn.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('1px');
      const p = (await head.locator('.diff-path').boundingBox())!;
      const b = (await btn.boundingBox())!;
      expect(p.x).toBeLessThan(b.x);
      await page.screenshot({ path: `/tmp/cs-transcript-diff-${name}.png` });
    });
  });
}

test.describe('phone tool titles', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test('the time sits under a title that wraps instead of truncating', async ({ page }) => {
    await page.goto('/app/dev-harness.html?chat=chat_tools');
    const row = page.locator('.tool-summary:has(.tool-time)').first();
    await expect(row).toBeVisible();
    const t = (await row.locator('.tool-summary-text').boundingBox())!;
    const time = (await row.locator('.tool-time').boundingBox())!;
    expect(time.y).toBeGreaterThanOrEqual(t.y + t.height - 1);
    expect(
      await row.locator('.tool-summary-text').evaluate((el) => getComputedStyle(el).whiteSpace),
    ).toBe('normal');
    await page.screenshot({ path: '/tmp/cs-transcript-tooltitles-phone.png' });
  });
});
