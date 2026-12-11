import { test, expect } from '@playwright/test';

// The filter and the list options sit on one line under the Manager row. At any
// sidebar width both triggers stay inside the sidebar, and the options menu opens
// within it rather than past the window edge.
const HARNESS = '/app/dev-harness.html';

for (const width of [1280, 1000, 800]) {
  test(`filter, options trigger and options menu fit the sidebar at ${width}px wide`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(HARNESS);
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
