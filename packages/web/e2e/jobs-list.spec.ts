import { test, expect, type Page } from '@playwright/test';

// The Jobs tab in a real browser (dev harness, stubbed API): rows,
// the Filter menu, the row menu, sequences, archived links.

const ROUTE = '/app/dev-harness.html?route=/jobs';
const NOW = Date.now();

const job = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: id,
  enabled: true,
  trigger: { type: 'cron', expression: '0 7 * * 1' },
  filter: null,
  action: { type: 'spawn', hostId: 'd1', folder: '/work', skill: `${id}-skill` },
  createdAt: 1,
  updatedAt: 1,
  latestRun: { ts: NOW - 3_600_000, status: 'ok' },
  ...over,
});

const JOBS = [
  job('alpha', { name: 'Alpha', group: 'Life' }),
  job('beta', {
    name: 'Beta',
    group: 'Life',
    enabled: false,
    latestRun: { ts: NOW - 60_000, status: 'dispatch-error' },
  }),
  job('gamma', {
    name: 'Gamma',
    trigger: { type: 'webhook', address: 'a_hook' },
    action: { type: 'script', hostId: 'd1', folder: '/work', command: 'true' },
    latestRun: null,
  }),
  job('head', { name: 'Deploy pending', createdAt: 5 }),
  job('s1', { name: 'After smoke', createdAt: 6, trigger: { type: 'follows', jobId: 'head' } }),
  job('s2', {
    name: 'Post notes',
    createdAt: 7,
    trigger: { type: 'follows', jobId: 's1', on: 'any' },
  }),
  job('lost', { name: 'Lost step', trigger: { type: 'follows', jobId: 'nowhere' } }),
  job('old', { name: 'Old watcher', archived: true }),
  job('done', { name: 'Book dentist', oneOff: true, expiredAt: 1_700_000_000_000 }),
];

interface Write {
  method: string;
  url: string;
  body: unknown;
}

async function stub(page: Page, jobs: unknown[] = JOBS): Promise<Write[]> {
  const writes: Write[] = [];
  // The row names the sender, read from the job's address.
  await page.route('**/api/addresses', (r) =>
    r.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        addresses: [
          {
            id: 'a_hook',
            name: 'Todoist',
            preset: 'todoist',
            check: { type: 'none' },
            createdAt: 1,
            updatedAt: 1,
            jobCount: 1,
          },
        ],
      }),
    }),
  );
  // Newest first: the broad list route goes first so the runs and queue routes win their own URLs.
  await page.route('**/api/jobs**', (r) => {
    const req = r.request();
    if (req.method() !== 'GET') {
      writes.push({ method: req.method(), url: req.url(), body: req.postDataJSON() ?? null });
      return r.fulfill({ contentType: 'application/json', body: '{}' });
    }
    return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ jobs }) });
  });
  await page.route('**/api/jobs/*/runs**', (r) =>
    r.fulfill({ contentType: 'application/json', body: '{"runs":[]}' }),
  );
  await page.route('**/api/jobs/*/queue', (r) =>
    r.fulfill({
      contentType: 'application/json',
      body: '{"concurrency":null,"inFlight":[],"queued":[]}',
    }),
  );
  return writes;
}

const ids = (page: Page) =>
  page
    .locator('[data-testid=jobs-list] li.jr')
    .evaluateAll((els) => els.map((e) => (e.getAttribute('data-testid') ?? '').slice(4)));

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 }, timezoneId: 'UTC' });

  test('rows say the schedule, what runs, the last run and the state', async ({ page }) => {
    await stub(page);
    await page.goto(ROUTE);
    await expect(page.getByTestId('job-alpha')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('job-trigger-alpha')).toHaveText('Mon 07:00');
    await expect(page.getByTestId('job-what-alpha')).toHaveText('alpha-skill');
    await expect(page.getByTestId('job-what-gamma')).toHaveText('Script');
    await expect(page.getByTestId('job-trigger-gamma')).toHaveText('Todoist');
    await expect(page.getByTestId('job-last-alpha')).toHaveText('1h ago');
    await expect(page.getByTestId('job-dot-beta')).toHaveAttribute('title', 'Off');
    await expect(page.getByTestId('job-dot-alpha')).toHaveAttribute('title', 'Last run succeeded');
  });

  test('groups are headings, sequences and the broken step sit below, archived is a link', async ({
    page,
  }) => {
    await stub(page);
    await page.goto(ROUTE);
    await expect(page.getByRole('heading', { name: 'Life' })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('heading', { name: 'Ungrouped' })).toBeVisible();
    const seq = page.getByTestId('sequence-head');
    await expect(seq.getByTestId('job-s1')).toContainText('2');
    await expect(seq.getByTestId('job-s1')).toContainText('On success');
    await expect(seq.getByTestId('job-s2')).toContainText('Always');
    await expect(page.getByTestId('job-trigger-lost')).toHaveText('Parent missing');
    await expect(page.getByTestId('job-old')).toHaveCount(0);
    await page.getByTestId('jobs-archived-toggle').click();
    await expect(page.getByTestId('job-old')).toBeVisible();
    await expect(page.getByTestId('jobs-finished-toggle')).toHaveText('Finished one-offs (1)');
  });

  test('clicking a row opens its runs tab', async ({ page }) => {
    await stub(page);
    await page.goto(ROUTE);
    await page.getByTestId('job-alpha').click({ position: { x: 300, y: 10 } });
    await expect(page.getByTestId('job-runs-tab')).toBeVisible();
  });

  test('the switch writes only the enable change', async ({ page }) => {
    const writes = await stub(page);
    await page.goto(ROUTE);
    await page.getByTestId('job-toggle-alpha').locator('xpath=..').click();
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0]).toMatchObject({ method: 'POST' });
    expect(writes[0]!.url).toContain('/api/jobs/alpha/disable');
  });

  test('the row menu: six actions; Delete asks first and names the job', async ({ page }) => {
    const writes = await stub(page);
    await page.goto(ROUTE);
    await page.getByTestId('job-more-alpha').click();
    await expect(page.getByTestId('job-menu').getByRole('menuitem')).toHaveText([
      'Run now',
      'Edit',
      'Add next step',
      'Duplicate',
      'Archive',
      'Delete',
    ]);
    await page.getByTestId('job-menu-delete').click();
    await expect(page.getByRole('dialog')).toContainText('Alpha');
    await page.getByRole('button', { name: 'Cancel' }).click();
    expect(writes).toEqual([]);
    await page.getByTestId('job-alpha').click({ button: 'right', position: { x: 300, y: 10 } });
    await page.getByTestId('job-menu-delete').click();
    await page.getByRole('button', { name: 'Delete', exact: true }).last().click();
    await expect.poll(() => writes.map((w) => w.method)).toEqual(['DELETE']);
  });

  test('a failed archive says so', async ({ page }) => {
    await stub(page);
    await page.route('**/api/jobs/alpha', (r) =>
      r.request().method() === 'PATCH'
        ? r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"nope"}' })
        : r.fallback(),
    );
    await page.goto(ROUTE);
    await page.getByTestId('job-more-alpha').click();
    await page.getByTestId('job-menu-archive').click();
    await expect(page.getByTestId('job-alpha')).toContainText('Not sent: Host refused');
  });

  test('search narrows the rows and says when nothing matches', async ({ page }) => {
    await stub(page);
    await page.goto(ROUTE);
    await page.getByTestId('jobs-search').fill('todoist');
    await expect(page.getByTestId('job-gamma')).toBeVisible();
    await expect(page.getByTestId('job-alpha')).toHaveCount(0);
    await page.getByTestId('jobs-search').fill('zzzz');
    await expect(page.getByTestId('jobs-no-matches')).toBeVisible();
  });

  test('the Filter menu sorts and filters, and Clear resets it', async ({ page }) => {
    await stub(page);
    await page.goto(ROUTE);
    await page.getByTestId('jobs-filter').click();
    await page.getByTestId('jobs-sort-name').click();
    await page.getByTestId('jobs-status-disabled').click();
    await expect(page.getByTestId('jobs-filter')).toContainText('1');
    await expect.poll(() => ids(page)).toEqual(['beta']);
    await page.getByTestId('jobs-filter-clear').click();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('jobs-filter-menu')).toHaveCount(0);
    await expect.poll(() => ids(page)).toEqual(['alpha', 'beta', 'gamma']);
  });

  test('a click off the Filter menu closes it', async ({ page }) => {
    await stub(page);
    await page.goto(ROUTE);
    await page.getByTestId('jobs-filter').click();
    await expect(page.getByTestId('jobs-filter-menu')).toBeVisible();
    await page.getByTestId('jobs-search').click();
    await expect(page.getByTestId('jobs-filter-menu')).toHaveCount(0);
  });

  test('an empty list says No jobs and still offers New job', async ({ page }) => {
    await stub(page, []);
    await page.goto(ROUTE);
    await expect(page.getByTestId('jobs-empty')).toHaveText('No jobs');
    await expect(page.getByTestId('jobs-new')).toBeVisible();
  });
});

test.describe('trigger labels, read from Europe/London', () => {
  test.use({ viewport: { width: 1440, height: 900 }, timezoneId: 'Europe/London' });

  const cron = (id: string, expression: string, timezone?: string) =>
    job(id, { trigger: { type: 'cron', expression, ...(timezone ? { timezone } : {}) } });

  test('cron schedules read as phrases, with raw cron kept only for what cannot be phrased', async ({
    page,
  }) => {
    const schedules: ReadonlyArray<[id: string, expression: string, label: string]> = [
      ['interval', '*/5 * * * *', 'Every 5 min'],
      ['every4h', '0 */4 * * *', 'Every 4 h'],
      ['hours', '0 9-22 * * *', 'every hour between 9am and 10pm'],
      ['halfhours', '0,30 7-22 * * *', 'every 30 minutes between 7am and 10pm'],
      ['several', '17 7,11,15,19 * * *', 'at 7:17am, 11:17am, 3:17pm and 7:17pm'],
      ['twice', '0 9,22 * * *', 'at 9am and 10pm'],
      ['daily', '0 9 * * *', 'Daily 09:00'],
      ['weekly', '0 9 * * 5', 'Fri 09:00'],
      ['weird', '*/5 9-17/2 * * *', 'cron · */5 9-17/2 * * *'],
    ];
    await stub(
      page,
      schedules.map(([id, expression]) => cron(id, expression, 'Europe/London')),
    );
    await page.goto(ROUTE);
    for (const [id, , label] of schedules) {
      await expect(page.getByTestId(`job-trigger-${id}`)).toHaveText(label);
    }
    await expect(page.getByText('cron ·')).toHaveCount(1);

    await page.getByTestId('jobs-search').fill('between 7am and 10pm');
    await expect(page.getByTestId('job-halfhours')).toBeVisible();
    await expect(page.getByTestId('job-hours')).toHaveCount(0);
  });

  test('a UTC job is labelled, a job in the reader’s zone is not, and a foreign zone is named', async ({
    page,
  }) => {
    await stub(page, [
      cron('utc', '0 9 * * 5'),
      cron('london', '0 9 * * *', 'Europe/London'),
      cron('ny', '0 9 * * 1-5', 'America/New_York'),
    ]);
    await page.goto(ROUTE);
    await expect(page.getByTestId('job-trigger-utc')).toHaveText('Fri 09:00 UTC');
    await expect(page.getByTestId('job-trigger-london')).toHaveText('Daily 09:00');
    await expect(page.getByTestId('job-trigger-ny')).toHaveText('Weekdays 09:00 America/New_York');

    await page.getByTestId('jobs-search').fill('America/New_York');
    await expect(page.getByTestId('job-ny')).toBeVisible();
    await expect(page.getByTestId('job-utc')).toHaveCount(0);
  });
});

for (const [path, testid] of [
  ['/jobs/j1/runs?run=42', 'job-runs-tab'],
  ['/jobs/j1/prompt', 'job-prompt-tab'],
  ['/jobs/sequence/j1', 'job-sequence-tab'],
] as const) {
  test(`${path} opens its own job tab`, async ({ page }) => {
    await stub(page, [job('j1', { name: 'Job' })]);
    await page.goto(`/app/dev-harness.html?route=${encodeURIComponent(path)}`);
    await expect(page.getByTestId(testid)).toBeVisible();
  });
}
