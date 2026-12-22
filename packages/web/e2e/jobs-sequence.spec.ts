import { test, expect, type Page } from '@playwright/test';

// The Sequence tab in a real browser: steps in order, change the conditions and
// the order, remove a step, save. A save writes only the changed jobs, head
// outwards, and stops at the first failure.

const ROUTE = '/app/dev-harness.html?route=/jobs/sequence/head';

const job = (id: string, trigger: unknown, createdAt: number) => ({
  id,
  name: id,
  enabled: true,
  trigger,
  filter: null,
  action: { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'go' },
  createdAt,
  updatedAt: createdAt,
});

const JOBS = [
  job('head', { type: 'cron', expression: '*/5 * * * *' }, 1),
  job('a', { type: 'follows', jobId: 'head' }, 2),
  job('b', { type: 'follows', jobId: 'a', on: 'any' }, 3),
  job('c', { type: 'follows', jobId: 'b' }, 4),
];

interface Write {
  method: string;
  id: string;
  body: unknown;
}

async function stub(page: Page, failOn?: string): Promise<Write[]> {
  const writes: Write[] = [];
  await page.route('**/api/jobs**', (r) => {
    const req = r.request();
    if (req.method() === 'GET') {
      return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ jobs: JOBS }) });
    }
    const id = new URL(req.url()).pathname.split('/').pop()!;
    writes.push({ method: req.method(), id, body: req.postDataJSON() ?? null });
    if (id === failOn) {
      return r.fulfill({
        status: 500,
        contentType: 'application/json',
        body: '{"error":"refused"}',
      });
    }
    return r.fulfill({ contentType: 'application/json', body: '{}' });
  });
  return writes;
}

const order = (page: Page) =>
  page
    .locator(
      '[data-testid^=step-]:not([data-testid*=cond]):not([data-testid*=up]):not([data-testid*=down]):not([data-testid*=remove])',
    )
    .evaluateAll((els) => els.map((e) => (e.getAttribute('data-testid') ?? '').slice(5)));

test.use({ viewport: { width: 1440, height: 900 } });

test('shows the head and numbered steps; Save is off until something changes', async ({ page }) => {
  await stub(page);
  await page.goto(ROUTE);
  await expect(page.getByText('head sequence')).toBeVisible({ timeout: 15_000 });
  expect(await order(page)).toEqual(['head', 'a', 'b', 'c']);
  await expect(page.getByTestId('step-c')).toContainText('4');
  await expect(page.getByTestId('step-cond-b')).toHaveValue('any');
  await expect(page.getByTestId('sequence-save')).toBeDisabled();
});

test('a reorder writes the three re-pointed jobs head outwards, in one save', async ({ page }) => {
  const writes = await stub(page);
  await page.goto(ROUTE);
  await page.getByTestId('step-down-a').click();
  expect(await order(page)).toEqual(['head', 'b', 'a', 'c']);
  await page.getByTestId('sequence-save').click();
  await expect.poll(() => writes.map((w) => w.id)).toEqual(['b', 'a', 'c']);
  expect(writes.every((w) => w.method === 'PATCH')).toBe(true);
  expect(writes[0]!.body).toEqual({ trigger: { type: 'follows', jobId: 'head', on: 'success' } });
});

test('a condition change writes just that job', async ({ page }) => {
  const writes = await stub(page);
  await page.goto(ROUTE);
  await page.getByTestId('step-cond-c').selectOption('any');
  await page.getByTestId('sequence-save').click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({
    id: 'c',
    body: { trigger: { type: 'follows', jobId: 'b', on: 'any' } },
  });
});

test('removing a step deletes its job after naming it, and re-points the next', async ({
  page,
}) => {
  const writes = await stub(page);
  await page.goto(ROUTE);
  await page.getByTestId('step-remove-b').click();
  expect(await order(page)).toEqual(['head', 'a', 'c']);
  await page.getByTestId('sequence-save').click();
  await expect(page.getByRole('dialog')).toContainText('“b”');
  await page.getByRole('button', { name: 'Delete', exact: true }).last().click();
  await expect
    .poll(() => writes.map((w) => `${w.method} ${w.id}`))
    .toEqual(['PATCH c', 'DELETE b']);
});

test('the first failure stops the save, is reported, and the page returns to the server copy', async ({
  page,
}) => {
  const writes = await stub(page, 'a');
  await page.goto(ROUTE);
  await page.getByTestId('step-down-a').click();
  await page.getByTestId('sequence-save').click();
  await expect(page.getByTestId('not-sent-changes').first()).toContainText('Not sent');
  expect(writes.map((w) => w.id)).toEqual(['b', 'a']);
  expect(await order(page)).toEqual(['head', 'a', 'b', 'c']);
  await expect(page.getByTestId('sequence-save')).toBeDisabled();
});

test('Add step seeds a new job that follows the last step', async ({ page }) => {
  await stub(page);
  await page.goto(ROUTE);
  await page.getByTestId('sequence-add-step').click();
  const seeded = () =>
    page.evaluate(
      () => JSON.parse(localStorage.getItem('patch.job-drafts.v2') ?? '{}').new?.trigger,
    );
  await expect.poll(seeded).toEqual({ type: 'follows', jobId: 'c', on: 'success' });
});
