import { test, expect } from '@playwright/test';

// spec/14 § Sidebar §1: the brand row's right-hand cluster (connection dot,
// "open sidebar in new window", collapse chevron) is sidebar chrome and must
// stay inside the sidebar at EVERY width the user can drag it to.
//
// This can only be proven in a real browser. `.sb-brand` is a flex row whose
// left item `.brand-row` defaults to `min-width: auto`, so it refuses to shrink
// below its content and pushes `.sb-brand-right` past the sidebar's right edge.
// `.sb` is `overflow: hidden` + `contain: layout paint`, so the overflowing
// controls are not merely ugly — they are clipped away and stop hit-testing:
// `elementFromPoint` over the collapse chevron returns the chat header behind
// it. jsdom has no layout, so only a real browser catches this.
//
// Two independent triggers, both covered below:
//  1. The `LOCAL · host` dev badge (`nowrap`, non-shrinking) blows the row out
//     at the DEFAULT 280px width — which is why local review could never click
//     the collapse chevron.
//  2. Even with no badge at all, the row overflows at the 200px MINIMUM width
//     that `uiStore.setSidebarWidth` clamps to — so this clips in production.
const HARNESS = '/app/dev-harness.html?chat=chat_bus';

/** Drag the sidebar to `w` px via the real store, and wait for layout to settle. */
async function setSidebarWidth(page: import('@playwright/test').Page, w: number): Promise<void> {
  await page.evaluate((width) => {
    (
      window as unknown as {
        __uiStore: { getState: () => { setSidebarWidth: (n: number) => void } };
      }
    ).__uiStore
      .getState()
      .setSidebarWidth(width);
  }, w);
  await expect(page.getByTestId('sidebar')).toHaveJSProperty('offsetWidth', w);
}

/**
 * What the browser would actually deliver a click at the centre of `testId` to.
 * Returns the `data-testid` of the topmost element there, walking up from the
 * hit node so a click landing on the button's inner <svg> still resolves to the
 * button. `null` when the point belongs to something else entirely.
 */
async function hitTestId(
  page: import('@playwright/test').Page,
  testId: string,
): Promise<string | null> {
  const box = (await page.getByTestId(testId).boundingBox())!;
  return page.evaluate(
    ([x, y]) => {
      let el = document.elementFromPoint(x, y);
      while (el) {
        const id = el.getAttribute('data-testid');
        if (id) return id;
        el = el.parentElement;
      }
      return null;
    },
    [box.x + box.width / 2, box.y + box.height / 2] as const,
  );
}

test.describe('sidebar brand-row overflow', () => {
  test('the header controls stay inside the sidebar at the default width', async ({ page }) => {
    await page.goto(HARNESS);
    const sidebar = page.getByTestId('sidebar');
    await expect(sidebar).toBeVisible();

    // The dev badge is present here (the harness is a development build), which
    // is exactly the condition that used to push the cluster out of the box.
    await expect(page.getByTestId('dev-source-badge')).toBeVisible();

    const sbBox = (await sidebar.boundingBox())!;
    const rightCluster = page.locator('.sb-brand-right');
    const clusterBox = (await rightCluster.boundingBox())!;

    // The whole cluster is within the sidebar's own box. Before the fix its
    // right edge measured ~420 inside a 280px sidebar.
    expect(clusterBox.x).toBeGreaterThanOrEqual(sbBox.x);
    expect(clusterBox.x + clusterBox.width).toBeLessThanOrEqual(sbBox.x + sbBox.width);
  });

  test('the controls still win at the 200px MINIMUM sidebar width', async ({ page }) => {
    // The production case: no dev badge in the deployed bundle, but the cluster
    // measured 207px against a 200px floor, so it clipped there too.
    await page.goto(HARNESS);
    await expect(page.getByTestId('sidebar')).toBeVisible();
    await setSidebarWidth(page, 200);

    const sbBox = (await page.getByTestId('sidebar').boundingBox())!;
    const clusterBox = (await page.locator('.sb-brand-right').boundingBox())!;
    expect(clusterBox.x + clusterBox.width).toBeLessThanOrEqual(sbBox.x + sbBox.width);

    // Still hit-testable at the narrowest the user can drag to.
    expect(await hitTestId(page, 'sidebar-collapse')).toBe('sidebar-collapse');
    expect(await hitTestId(page, 'notif-bell')).toBe('notif-bell');
    expect(await hitTestId(page, 'conn-dot')).toBe('conn-dot');

    // The cluster is never the thing that shrinks: both controls keep
    // their full size at the minimum width.
    const collapseBox = (await page.getByTestId('sidebar-collapse').boundingBox())!;
    expect(collapseBox.width).toBeGreaterThanOrEqual(26);

    // By here the badge has stood down entirely rather than surviving as a
    // border-cut stub. The wordmark and its dot are the only other tenants of
    // the row (§ Chat panel header took Back / Forward), so at 200px it now
    // fits whole — and either way it is never painted past the row's right
    // edge, which is the thing that actually reads as broken.
    await expect(page.getByTestId('dev-source-badge')).toBeHidden();
    const mark = page.locator('.brand-mark');
    await expect(mark).toHaveText('patch');
    const markBox = (await mark.boundingBox())!;
    const rowBox = (await page.locator('.brand-row').boundingBox())!;
    expect(markBox.x + markBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 1);
    const dotBox = (await page.getByTestId('conn-dot').boundingBox())!;
    expect(dotBox.x + dotBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 1);
  });
});

// The filter and the list options sit on one line under the Manager row. At any
// sidebar width both triggers stay inside the sidebar, and the options menu opens
// within it rather than past the window edge.
const LIST_HARNESS = '/app/dev-harness.html';

for (const width of [1280, 1000, 800]) {
  test(`filter, options trigger and options menu fit the sidebar at ${width}px wide`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(LIST_HARNESS);
    const sb = (await page.getByTestId('sidebar').boundingBox())!;
    const inside = (box: { x: number; width: number }, what: string): void => {
      expect(box.x, `${what} left edge`).toBeGreaterThanOrEqual(sb.x - 0.5);
      expect(box.x + box.width, `${what} right edge`).toBeLessThanOrEqual(sb.x + sb.width + 0.5);
    };
    inside((await page.getByTestId('sidebar-view-trigger').boundingBox())!, 'filter');
    inside((await page.getByTestId('list-options-trigger').boundingBox())!, 'options trigger');
    await page.getByTestId('list-options-trigger').click();
    inside((await page.getByRole('menu').last().boundingBox())!, 'options menu');
  });
}

// The controls row is the filter on the left and grouping/sort on the right
// (SidebarListHeader), spaced apart: each sizes to its label and neither overflows the row.

const CONTROLS_HARNESS = '/app/dev-harness.html?chat=chat_md';

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 390, height: 800 },
]) {
  test(`filter and list options sit side by side inside the controls row at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto(CONTROLS_HARNESS);
    if (viewport.width < 768) await page.getByTestId('sidebar-expand').click();
    const controls = page.locator('.sidebar-controls');
    const trigger = page.getByTestId('sidebar-view-trigger');
    const options = page.getByTestId('list-options-trigger');
    await expect(trigger).toBeVisible();
    await expect(options).toBeVisible();
    // Poll: the sidebar may still be animating open at narrow widths.
    await expect
      .poll(async () => {
        const c = (await controls.boundingBox())!;
        const t = (await trigger.boundingBox())!;
        const o = (await options.boundingBox())!;
        const inside = t.x >= c.x - 1 && o.x + o.width <= c.x + c.width + 1;
        const apart = t.x + t.width <= o.x + 1;
        return inside && apart;
      })
      .toBe(true);
  });
}
