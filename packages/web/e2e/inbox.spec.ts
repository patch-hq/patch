import { test, expect, type Page } from '@playwright/test';

// Inbox and reports (spec/14 § Inbox, § Triage, § Reports) in a real browser.
// `?inbox=demo` turns the Inbox on and seeds two open reports, as
// `reports.state` would; the server's report routes are answered here.
const INBOX = '/app/dev-harness.html?route=/inbox&ws=fake&inbox=demo';

type Reports = {
  getState: () => { apply: (e: unknown) => void; open: { id: string }[] };
};

async function answerReports(page: Page): Promise<string[]> {
  const done: string[] = [];
  await page.route('**/api/reports/*/done', async (route) => {
    done.push(new URL(route.request().url()).pathname.split('/')[3] ?? '');
    await route.fulfill({ json: { ok: true } });
  });
  await page.route('**/api/reports?*', (route) =>
    route.fulfill({
      json: {
        reports: [
          {
            id: 'r-old',
            chatId: 'chat_md',
            title: 'Weekly backup check',
            body: 'All 4 backups ran.',
            createdAt: Date.now() - 86_400_000,
            doneAt: Date.now() - 80_000_000,
          },
        ],
        more: false,
      },
    }),
  );
  return done;
}

for (const [label, size] of [
  ['desktop', { width: 1280, height: 800 }],
  ['phone', { width: 412, height: 900 }],
] as const) {
  test.describe(`inbox — ${label}`, () => {
    test.use({ viewport: size });

    test('lists open reports newest first, Done takes one away, and Done lists it', async ({
      page,
    }) => {
      const done = await answerReports(page);
      await page.goto(INBOX);
      const email = page.getByTestId('inbox-report-r-email');
      await expect(email).toBeVisible();
      await expect(email.getByTestId('report-title')).toHaveText('3 emails need a reply today');
      await expect(email.locator('.md li')).toHaveCount(3);
      await expect(page.getByTestId(/^inbox-report-/)).toHaveCount(2);
      await expect(page.locator('[data-testid^="inbox-report-"]').first()).toHaveAttribute(
        'data-testid',
        'inbox-report-r-email',
      );
      // The count is decisions and reports together (the harness has open decisions too).
      const count = page.getByTestId('inbox-count');
      await expect(count).toHaveText(/^\d+ waiting$/);
      const before = parseInt((await count.textContent()) ?? '', 10);

      // Nothing overflows the window at this width.
      const overflow = await email.evaluate((n) => n.scrollWidth > n.clientWidth + 1);
      expect(overflow).toBe(false);

      await email.getByTestId('report-done').click();
      await expect(email).toHaveCount(0);
      await expect(count).toHaveText(`${before - 1} waiting`);
      expect(done).toEqual(['r-email']);

      await page.getByTestId('inbox-done-toggle').click();
      await expect(page.getByTestId('inbox-done-r-old')).toContainText('Weekly backup check');
      await expect(page.getByTestId('inbox-done-r-old').getByTestId('report-done')).toHaveCount(0);
    });

    test('Open chat opens the chat the report came from', async ({ page }) => {
      await answerReports(page);
      await page.goto(INBOX);
      await page.getByTestId('inbox-report-r-bugs').getByTestId('report-open').click();
      await expect(page.locator('[data-chat-id="chat_md"]').first()).toBeVisible();
    });

    test('a failed Done brings the report back and says so', async ({ page }) => {
      await page.route('**/api/reports/*/done', (route) =>
        route.fulfill({ status: 500, json: { error: 'boom' } }),
      );
      await page.goto(INBOX);
      const email = page.getByTestId('inbox-report-r-email');
      await email.getByTestId('report-done').click();
      await expect(email).toBeVisible();
      await expect(page.getByText(/Mark done failed/i).first()).toBeVisible();
    });
  });
}

test('the Inbox is off without the experimental switch', async ({ page }) => {
  await page.goto('/app/dev-harness.html?route=/inbox&ws=fake');
  await expect(page.getByTestId('inbox-off')).toBeVisible();
});

test('the reports store is seeded only by the demo', async ({ page }) => {
  await page.goto(INBOX);
  const ids = await page.evaluate(() =>
    (window as unknown as { __reports: Reports }).__reports.getState().open.map((r) => r.id),
  );
  expect(ids).toEqual(['r-email', 'r-bugs']);
});
