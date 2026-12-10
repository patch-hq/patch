import { test, expect } from '@playwright/test';

// Each job tab kind opens from its own address and renders its own content.
for (const [path, testid] of [
  ['/jobs/j1/runs?run=42', 'job-runs-tab'],
  ['/jobs/j1/prompt', 'job-prompt-tab'],
  ['/jobs/sequence/j1', 'job-sequence-tab'],
] as const) {
  test(`${path} opens its tab`, async ({ page }) => {
    await page.route('**/api/jobs**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{"jobs":[]}' }),
    );
    await page.goto(`/app/dev-harness.html?route=${encodeURIComponent(path)}`);
    await expect(page.getByTestId(testid)).toBeVisible();
  });
}
