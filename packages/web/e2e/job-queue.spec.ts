import { test, expect, type Page } from '@playwright/test';

// The job's runs tab: what it is running now (and waiting on), the history
// behind it, held fires out of the way, and ↑/↓ through the runs.

const JOB_ID = 'j_01KZSAG4ZNEZCNVA5AA3T4QHCA';
const FOLDER = '/home/tom/projects/portfolio';
const RUNS_URL = `/app/dev-harness.html?route=/jobs/${JOB_ID}/runs`;
const NOW = Date.parse('2026-09-07T09:00:00Z');

const JOB = {
  id: JOB_ID,
  name: 'App Updates',
  enabled: true,
  trigger: { type: 'cron', expression: '0 7 * * 1', timezone: 'Europe/London' },
  filter: null,
  action: { type: 'spawn', hostId: 'd1', folder: FOLDER, skill: 'app-update' },
  concurrency: 1,
  // This year's: a date in another year is shown with its year.
  nextFireAt: Date.UTC(new Date().getFullYear(), 11, 14, 7),
  createdAt: 1,
  updatedAt: 1,
};

const run = (i: number, over: Record<string, unknown> = {}) => ({
  ts: NOW - i * 60_000,
  jobId: JOB_ID,
  status: 'ok',
  trigger: 'cron',
  action: { type: 'spawn', chatId: `chat-${i}` },
  ...over,
});

const json = (body: unknown) => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

async function stub(
  page: Page,
  opts: { runs?: unknown[]; inFlight?: unknown[]; queued?: unknown[] },
): Promise<void> {
  const runs = opts.runs ?? [];
  // Registered broadest-first: playwright tries handlers in reverse order.
  await page.route('**/api/jobs**', (r) => r.fulfill(json({ jobs: [JOB] })));
  await page.route(`**/api/jobs/${JOB_ID}/runs**`, (r) => {
    const limit = Number(new URL(r.request().url()).searchParams.get('limit') ?? 50);
    return r.fulfill(json({ runs: runs.slice(0, limit) }));
  });
  await page.route(`**/api/jobs/${JOB_ID}/queue**`, (r) =>
    r.fulfill(json({ concurrency: 1, inFlight: opts.inFlight ?? [], queued: opts.queued ?? [] })),
  );
}

const rows = (page: Page) => page.locator('[data-testid="runs-card"] li');

test.describe('job runs tab', () => {
  test('shows the facts, the running fire first, then history', async ({ page }) => {
    await stub(page, {
      runs: [
        run(1),
        run(2, { status: 'dispatch-error', error: 'Host offline', action: undefined }),
      ],
      inFlight: [
        {
          chatId: 'chat-live',
          localId: 'l1',
          startedAt: NOW,
          trigger: 'cron',
          actionType: 'spawn',
          hostId: 'd1',
        },
      ],
      queued: [
        {
          fireId: 'f2',
          queuedAt: NOW + 1,
          chatId: 'chat-wait',
          trigger: 'cron',
          actionType: 'spawn',
          hostId: 'd1',
        },
      ],
    });
    await page.goto(RUNS_URL);
    await expect(page.getByRole('heading', { name: 'App Updates' })).toBeVisible({
      timeout: 15_000,
    });

    const facts = page.getByTestId('job-facts');
    await expect(facts.locator('dt')).toHaveText(['Schedule', 'Next run', 'Skill', 'Folder']);
    await expect(facts).toContainText('Mon 07:00');
    await expect(facts).toContainText('14 Dec 07:00');
    await expect(facts).toContainText('app-update');
    await expect(facts).toContainText('portfolio');

    await expect(rows(page)).toHaveCount(4);
    await expect(page.getByTestId('run-live')).toHaveCount(2);
    await expect(rows(page).nth(0)).toHaveAttribute('data-testid', 'run-live');
    await expect(rows(page).nth(0).locator('a')).toHaveAttribute('href', '/app/chats/chat-live');
    // A queued fire has not been sent: nothing to open yet.
    await expect(rows(page).nth(1).locator('a')).toHaveCount(0);
    await expect(rows(page).nth(3)).toContainText('Host offline');
    await expect(rows(page).nth(3).locator('.dot')).toHaveClass(/failed/);
  });

  test('skipped fires sit behind a counted button', async ({ page }) => {
    await stub(page, {
      runs: [
        run(1),
        run(2, { status: 'gate-held', action: undefined }),
        run(3, { status: 'gate-held', action: undefined }),
      ],
    });
    await page.goto(RUNS_URL);
    const toggle = page.getByTestId('runs-held-toggle');
    await expect(toggle).toHaveText('Show 2 skipped', { timeout: 15_000 });
    await expect(rows(page)).toHaveCount(1);
    await toggle.click();
    await expect(toggle).toHaveText('Hide skipped');
    await expect(rows(page)).toHaveCount(3);
  });

  test('a 500-run history pages 25 at a time to the server ceiling', async ({ page }) => {
    await stub(page, { runs: Array.from({ length: 500 }, (_, i) => run(i)) });
    await page.goto(RUNS_URL);
    await expect(rows(page)).toHaveCount(25, { timeout: 15_000 });
    for (let n = 50; n <= 200; n += 25) {
      await page.getByTestId('runs-more').click();
      await expect(rows(page)).toHaveCount(n);
    }
    await expect(page.getByTestId('runs-more')).toHaveCount(0);
  });

  test('↑/↓ steps through runs that have a chat, moving focus', async ({ page }) => {
    await stub(page, {
      runs: [run(1), run(2, { status: 'dispatch-error', action: undefined }), run(3)],
    });
    await page.goto(RUNS_URL);
    const links = page.locator('a.run-line');
    await expect(links).toHaveCount(2, { timeout: 15_000 });
    // The first click splits the layout (which remounts this tab); stepping starts after it.
    await links.nth(0).click();
    await expect(page.locator('a.run-line')).toHaveCount(2);
    await links.nth(0).focus();
    await page.keyboard.press('ArrowDown');
    await expect(links.nth(1)).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(links.nth(0)).toBeFocused();
  });

  test('a ?run= link marks that run', async ({ page }) => {
    const runs = [run(1), run(2), run(3)];
    await stub(page, { runs });
    await page.goto(`${RUNS_URL}?run=${runs[1]!.ts}`);
    await expect(page.locator('[data-marked="true"]')).toHaveCount(1, { timeout: 15_000 });
    await expect(rows(page).nth(1)).toHaveAttribute('data-marked', 'true');
  });

  test('on a phone nothing overflows sideways', async ({ page }) => {
    await page.setViewportSize({ width: 400, height: 850 });
    await stub(page, {
      runs: [
        run(1, { error: 'x'.repeat(200), status: 'dispatch-error', action: undefined }),
        run(2),
      ],
    });
    await page.goto(RUNS_URL);
    await expect(rows(page)).toHaveCount(2, { timeout: 15_000 });
    const over = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(over).toBeLessThanOrEqual(0);
  });
});
