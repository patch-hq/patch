import { test, expect } from '@playwright/test';

// Real-browser e2e for TooltipHost (Todoist "patch icon tooltips are not
// working well" / spec/14 § Copy — Tooltips): the app draws its OWN tooltip
// rather than leaning on the browser's slow, unstyled, edge-clipping built-in
// one. Copy correctness is covered elsewhere (tooltip-copy.spec.ts); this
// covers the mechanism — it actually appears, on hover AND on keyboard focus,
// and it never runs off the edge of the window.

const HARNESS = '/app/dev-harness.html?chat=chat_md';
// The ⋯ button is icon-only, so its tooltip is its name.
const MORE_TIP = 'More';

test.describe('the app tooltip', () => {
  test('appears on keyboard focus, for a control reached without a pointer', async ({ page }) => {
    await page.goto(HARNESS);
    const moreBtn = page.getByTestId('action-more');
    await expect(moreBtn).toBeVisible();

    await moreBtn.focus();
    const tooltip = page.getByTestId('app-tooltip');
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toHaveText(MORE_TIP);
  });

  test('never runs off the edge of the window', async ({ page }) => {
    await page.goto(HARNESS);
    // The ⋯ button is the rightmost icon on the action rail, flush against
    // the edge of the header — the one place in the harness a centred
    // tooltip would clip without the flip.
    const menu = page.getByTestId('action-more');
    await expect(menu).toBeVisible();

    const tooltip = page.getByTestId('app-tooltip');
    // A background re-render can take the bubble down between "visible" and
    // the measurement; re-hover and measure again as one retried unit rather
    // than reading a box off a tooltip that has just gone.
    let box: { x: number; y: number; width: number; height: number } | null = null;
    await expect(async () => {
      await page.mouse.move(0, 0);
      await menu.hover();
      await expect(tooltip).toBeVisible({ timeout: 2000 });
      box = await tooltip.boundingBox();
      expect(box).not.toBeNull();
    }).toPass({ timeout: 15000 });

    const viewport = page.viewportSize();
    expect(box).not.toBeNull();
    expect(viewport).not.toBeNull();
    if (box && viewport) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    }
  });

  test('stacks above every other overlay the app styles', async ({ page }) => {
    await page.goto(HARNESS);
    await expect(page.getByTestId('action-more')).toBeVisible();

    const { tooltipZ, others } = await page.evaluate(() => {
      const zBySelector = new Map<string, number>();
      for (const sheet of Array.from(document.styleSheets)) {
        for (const rule of Array.from(sheet.cssRules)) {
          if (!(rule instanceof CSSStyleRule)) continue;
          const token = /^var\((--[\w-]+)\)$/.exec(rule.style.zIndex);
          const raw = token
            ? getComputedStyle(document.documentElement).getPropertyValue(token[1]!)
            : rule.style.zIndex;
          const z = Number(raw);
          if (raw.trim() !== '' && !Number.isNaN(z)) zBySelector.set(rule.selectorText, z);
        }
      }
      const tooltipZ = zBySelector.get('.app-tooltip');
      zBySelector.delete('.app-tooltip');
      const others = [...zBySelector].filter(([sel]) => !sel.startsWith('.dev-'));
      return { tooltipZ, others };
    });

    expect(tooltipZ).toBeDefined();
    expect(others.length).toBeGreaterThan(0);
    for (const [selector, z] of others) {
      expect(tooltipZ, `${selector} (${z})`).toBeGreaterThan(z);
    }
  });
});
