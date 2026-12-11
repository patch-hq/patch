import { test, expect } from '@playwright/test';
import { tabs } from './support/layout';

// Saving a new job turns its draft tab into the saved job in place: the same tab stays
// open and focused, now showing the job, with no extra tab and no jump to the list.

const SAVED = {
  id: 'job_new_1',
  name: 'Nightly check',
  enabled: true,
  filter: null,
  trigger: { type: 'cron', expression: '0 9 * * *' },
  action: { type: 'spawn', hostId: 'd1', folder: '/home/tom/projects/alpha', prompt: 'check' },
  createdAt: 1,
  updatedAt: 1,
};

test('saving a new job keeps its tab open as the saved job', async ({ page }) => {
  await page.route('**/api/folders', (r) =>
    r.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        hosts: [{ hostId: 'd1', roots: ['/home/tom/projects/alpha'], recent: [] }],
      }),
    }),
  );
  await page.route('**/api/jobs**', (r) => {
    const req = r.request();
    if (req.method() === 'POST') {
      return r.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify(SAVED),
      });
    }
    const single = req.url().includes(`/api/jobs/${SAVED.id}`);
    return r.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(single ? SAVED : { jobs: [SAVED] }),
    });
  });

  await page.goto('/app/dev-harness.html?route=/jobs/new');
  await expect(page.getByTestId('job-editor')).toBeVisible();
  const before = await tabs(page).count();
  const tabId = await page.locator('.pane-tab.active').getAttribute('data-testid');

  await page.getByTestId('job-name').fill(SAVED.name);
  await page.getByTestId('job-spawn-host-select').selectOption('d1');
  await page
    .getByTestId('job-spawn-folder')
    .selectOption(JSON.stringify(['d1', SAVED.action.folder]));
  await page.getByTestId('job-spawn-prompt').fill('check');
  const created = page.waitForRequest(
    (r) => r.method() === 'POST' && r.url().endsWith('/api/jobs'),
  );
  await page.getByTestId('job-save').click();
  await created;

  await expect(tabs(page)).toHaveCount(before);
  await expect(page.locator('.pane-tab.active')).toHaveAttribute('data-testid', tabId!);
  await expect(page.locator('.pane-tab.active')).toContainText(SAVED.name);
  await expect(page.getByTestId('jobs-route')).toHaveCount(0);
  await expect(page.getByTestId('job-editor')).toBeVisible();
});
