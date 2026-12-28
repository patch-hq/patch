import { test, expect } from '@playwright/test';

// Real-browser e2e for the job editor's end-condition chips (one-off, expired).

const JOBS_ROUTE = '/app/dev-harness.html?route=/jobs';

const RECURRING = {
  id: 'bus',
  name: 'bus-watch',
  enabled: true,
  trigger: { type: 'cron', expression: '57 8 * * 1-5' },
  filter: null,
  action: { type: 'spawn', hostId: 'd1', folder: '~/projects/nearest-bus', skill: 'bus-watch' },
  createdAt: 1,
  updatedAt: 1,
};

const PENDING_ONE_OFF = {
  id: 'parcel',
  name: 'parcel arrival',
  enabled: true,
  oneOff: true,
  trigger: { type: 'webhook', address: 'a_hook' },
  filter: null,
  action: { type: 'spawn', hostId: 'd1', folder: '~/projects/portfolio', prompt: 'track it' },
  createdAt: 2,
  updatedAt: 2,
};

const EXPIRED_A = {
  id: 'spent',
  name: 'book the dentist',
  enabled: false,
  oneOff: true,
  expiredAt: 1_700_000_000_000,
  trigger: { type: 'cron', expression: '0 9 * * *' },
  filter: null,
  action: { type: 'spawn', hostId: 'd1', folder: '~/projects/portfolio', prompt: 'ring them' },
  createdAt: 3,
  updatedAt: 3,
};

async function stubJobs(page: import('@playwright/test').Page, jobs: unknown[]) {
  // Row-level runs lookups first — they are also under /api/jobs.
  await page.route('**/api/jobs/*/runs**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ runs: [] }),
    }),
  );
  await page.route('**/api/jobs**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ jobs }),
    }),
  );
}

/** Opens a job's editor through its row menu, unfolding the finished jobs first if it is among them. */
async function editJob(page: import('@playwright/test').Page, id: string): Promise<void> {
  const row = page.getByTestId(`job-${id}`);
  const finished = page.getByTestId('jobs-finished-toggle');
  await expect(row.or(finished)).toBeVisible();
  if (!(await row.isVisible())) await finished.click();
  await page.getByTestId(`job-more-${id}`).click();
  await page.getByTestId('job-menu-edit').click();
}

/** The editor's own auxiliary fetches — empty is fine, the chips don't read them. */
async function stubEditorAux(page: import('@playwright/test').Page): Promise<void> {
  await page.route('**/api/folders', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ hosts: [] }),
    }),
  );
  await page.route('**/api/skills**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ skills: [] }),
    }),
  );
  await page.route('**/api/models**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ models: [] }),
    }),
  );
}

// The job's END CONDITION, on the editor page itself (spec/08 § One-off jobs).
// Before this, opening a one-off or expired job's editor showed nothing to
// say so — the list's own grouping was the only place either fact was visible
// (Patch Updates — "patch cant see end condition in job ui").
test.describe('job editor — end condition chips', () => {
  test('a pending one-off job is a One-off in the Job row and has no Expired chip', async ({
    page,
  }) => {
    await stubJobs(page, [PENDING_ONE_OFF]);
    await stubEditorAux(page);
    // `**/api/jobs**` above answers the list shape; the editor's own
    // `GET /api/jobs/parcel` needs the bare job, so register the specific
    // route AFTER the broad one — Playwright matches in reverse registration
    // order, so this one wins for that exact path.
    await page.route('**/api/jobs/parcel', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(PENDING_ONE_OFF),
      }),
    );
    await page.goto(JOBS_ROUTE);
    await editJob(page, 'parcel');
    await expect(page.getByTestId('job-kind-oneOff')).toHaveClass(/on/);
    await expect(page.getByTestId('job-editor-expired')).toHaveCount(0);
  });

  test('an expired job shows an Expired chip, and is a One-off', async ({ page }) => {
    await stubJobs(page, [EXPIRED_A]);
    await stubEditorAux(page);
    await page.route('**/api/jobs/spent', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(EXPIRED_A),
      }),
    );
    await page.goto(JOBS_ROUTE);
    await editJob(page, 'spent');
    await expect(page.getByTestId('job-editor-expired')).toHaveText('Expired');
    await expect(page.getByTestId('job-kind-oneOff')).toHaveClass(/on/);
  });

  test('an ordinary recurring job is Repeats and has no Expired chip', async ({ page }) => {
    await stubJobs(page, [RECURRING]);
    await stubEditorAux(page);
    await page.route('**/api/jobs/bus', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(RECURRING),
      }),
    );
    await page.goto(JOBS_ROUTE);
    await editJob(page, 'bus');
    await expect(page.getByTestId('job-editor')).toBeVisible();
    await expect(page.getByTestId('job-kind-repeats')).toHaveClass(/on/);
    await expect(page.getByTestId('job-editor-expired')).toHaveCount(0);
  });
});
