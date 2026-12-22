import { test, expect, type Page } from '@playwright/test';

// The Jobs tab in a real browser (dev harness, stubbed API): aligned rows,
// the Filter menu, the row menu, sequences, archived links, a phone width.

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

  test('rows are aligned columns: dot, name, schedule, skill, last run, switch, menu', async ({
    page,
  }) => {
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
    const x = async (id: string) => (await page.getByTestId(id).boundingBox())!.x;
    expect(await x('job-trigger-alpha')).toBe(await x('job-trigger-beta'));
    expect(await x('job-what-alpha')).toBe(await x('job-what-beta'));
    expect(await x('job-toggle-alpha')).toBeLessThan(await x('job-more-alpha'));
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

test.describe('phone', () => {
  test.use({ viewport: { width: 400, height: 850 } });

  test('rows stay inside the pane, with the menu reachable', async ({ page }) => {
    await stub(page);
    await page.goto(ROUTE);
    await expect(page.getByTestId('job-alpha')).toBeVisible({ timeout: 15_000 });
    const row = (await page.getByTestId('job-alpha').boundingBox())!;
    for (const id of ['job-more-alpha', 'job-toggle-alpha', 'job-last-alpha']) {
      const b = (await page.getByTestId(id).boundingBox())!;
      expect(b.x + b.width, id).toBeLessThanOrEqual(row.x + row.width + 0.5);
    }
    expect(row.height).toBeLessThan(100);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
  });
});
