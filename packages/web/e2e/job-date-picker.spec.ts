import { test, expect } from '@playwright/test';

// First day and Last day (More options → Active time) are date fields. They must
// fit inside the viewport on a phone, and a picked day is folded into the job.

const NEW_JOB = '/app/dev-harness.html?route=/jobs/new';

for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 800 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test.describe(`job editor first and last day — ${name}`, () => {
    test.use({ viewport });

    test.beforeEach(async ({ page }) => {
      const json = (body: unknown) => (route: import('@playwright/test').Route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      await page.route('**/api/folders**', json({ hosts: [] }));
      await page.route('**/api/skills**', json({ skills: [], paths: {} }));
      await page.route('**/api/jobs**', json({ jobs: [] }));
    });

    test('both days are date fields inside the viewport, and keep what is picked', async ({
      page,
    }) => {
      await page.goto(NEW_JOB);
      await page.getByTestId('job-more-toggle').click();
      for (const id of ['job-date-start', 'job-date-stop']) {
        const field = page.getByTestId(id);
        await expect(field).toHaveAttribute('type', 'date');
        const box = (await field.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      }
      await page.getByTestId('job-date-start').fill('2030-03-04');
      await expect(page.getByTestId('job-date-start')).toHaveValue('2030-03-04');
      await expect(page.getByTestId('job-editor-unsaved')).toBeVisible();
    });
  });
}
