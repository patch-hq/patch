import { test, expect, type Page } from '@playwright/test';

// spec/14 § Lifecycle views, in a real browser at scale: 2,400 archived chats
// answered through the chat query by the harness's stand-in server
// (`dev-harness-chats.ts`), so search, filters, sort, grouping, windowing, select
// all and bulk run as they do against the real one.
const N = 2400;
const HIDDEN = 5;
const ARCHIVED = N - HIDDEN;
const ARCHIVED_VIEW = `/app/dev-harness.html?chat=chat_bus&chats=${N}&route=/lifecycle/archived`;
const SHOTS = process.env['LIFECYCLE_SHOTS'];

type Server = {
  rows: Array<{ archivedAt: number; hidden: boolean; status: string; name: string }>;
  unarchive(n: number): void;
};
const server = (page: Page) =>
  page.evaluate(() => (window as never as { __chatsServer: Server }).__chatsServer.rows.length);

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

const total = (page: Page) => page.getByTestId('cq-total');
const groups = (page: Page) => page.getByTestId('cq-group');

async function pickFilter(page: Page, key: string): Promise<void> {
  await page.getByTestId('cq-filter-trigger').click();
  await page.getByTestId(`cq-filter-${key}`).click();
}

test.describe('lifecycle views', () => {
  test('the Archived view groups its chats by month and counts the whole query', async ({
    page,
  }) => {
    await page.goto(ARCHIVED_VIEW);
    await expect(total(page)).toHaveText(`${ARCHIVED.toLocaleString('en-GB')} chats`);
    await expect(groups(page).first()).toBeVisible();
    const labels = await groups(page).allTextContents();
    expect(new Set(labels).size).toBe(labels.length);
  });

  test('search narrows, a filter chip appears and removing it widens again', async ({ page }) => {
    await page.goto(ARCHIVED_VIEW);
    await expect(total(page)).toContainText('2,395');
    await page.getByTestId('lifecycle-search').fill('deploy');
    await expect(total(page)).not.toContainText('2,395');
    const searched = Number((await total(page).innerText()).replace(/[^\d]/g, ''));
    expect(searched).toBeGreaterThan(0);

    await pickFilter(page, 'pinned');
    await page.getByTestId('cq-filter-popup').getByLabel('Pinned', { exact: true }).check();
    await page.keyboard.press('Escape');
    const chip = page.getByTestId('cq-chip-pinned');
    await expect(chip).toHaveText('Pinned: Yes');
    await expect(total(page)).toHaveText(/^\d+ chats?$/);
    const narrowed = Number((await total(page).innerText()).replace(/[^\d]/g, ''));
    expect(narrowed).toBeLessThan(searched);

    await chip.click();
    await expect(chip).toHaveCount(0);
    await expect(total(page)).toHaveText(`${searched.toLocaleString('en-GB')} chats`);
  });

  test('a date quick pick and a custom range both filter by when it was archived', async ({
    page,
  }) => {
    await page.goto(ARCHIVED_VIEW);
    await expect(total(page)).toContainText('2,395');
    await pickFilter(page, 'archivedAt');
    await page.getByTestId('cq-pick-30d').click();
    await expect(page.getByTestId('cq-chip-archivedAt')).toContainText('Archived: From');
    // The harness archives four chats a day, newest first.
    const since = new Date().setHours(0, 0, 0, 0) - 29 * 86_400_000;
    const inLast30 = await page.evaluate(
      (from) =>
        (window as never as { __chatsServer: Server }).__chatsServer.rows.filter(
          (r) => !r.hidden && r.archivedAt >= from,
        ).length,
      since,
    );
    await expect(total(page)).toHaveText(`${inLast30} chats`);

    const day = (daysAgo: number): string => {
      const d = new Date(Date.now() - daysAgo * 86_400_000);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    await page.getByTestId('cq-range-from').fill(day(10));
    await page.getByTestId('cq-range-to').fill(day(5));
    await expect(total(page)).toHaveText(/^\d+ chats?$/);
    const n = Number((await total(page).innerText()).replace(/[^\d]/g, ''));
    expect(n).toBeGreaterThan(15);
    expect(n).toBeLessThan(30);
    await expect(page.getByTestId('cq-chip-archivedAt')).toContainText('–');
    await shot(page, '2-filter-menu-date-range');
  });

  test('every sort key runs both ways under the right group headings', async ({ page }) => {
    await page.goto(ARCHIVED_VIEW);
    await expect(total(page)).toContainText('2,395');
    const sorts: Array<{ key: string; first: Record<'desc' | 'asc', RegExp> }> = [
      { key: 'archivedAt', first: { desc: /^[A-Z][a-z]+( \d{4})?$/, asc: /^[A-Z][a-z]+ \d{4}$/ } },
      {
        key: 'lastActivity',
        first: { desc: /^[A-Z][a-z]+( \d{4})?$/, asc: /^[A-Z][a-z]+ \d{4}$/ },
      },
      { key: 'created', first: { desc: /^[A-Z][a-z]+( \d{4})?$/, asc: /^[A-Z][a-z]+ \d{4}$/ } },
      { key: 'name', first: { desc: /^T$/, asc: /^D$/ } },
      { key: 'project', first: { desc: /^recipes$/, asc: /^cadence$/ } },
    ];
    for (const { key, first } of sorts) {
      await page.getByTestId('cq-sort-trigger').click();
      await page.getByTestId(`cq-sort-${key}`).click();
      // Every key opens in its own natural direction; the menu flips it.
      for (const dir of ['desc', 'asc'] as const) {
        await page.getByTestId(`cq-dir-${dir}`).click();
        await expect(groups(page).first()).toHaveText(first[dir]);
      }
      await page.keyboard.press('Escape');
    }
    await page.getByTestId('cq-sort-trigger').click();
    await page.getByTestId('cq-sort-messages').click();
    await expect(groups(page)).toHaveCount(0);
    await shot(page, '3-sort-menu');
  });

  test('a long list is windowed and pages in as it is scrolled', async ({ page }) => {
    await page.goto(ARCHIVED_VIEW);
    await expect(total(page)).toContainText('2,395');
    const rows = page.locator('[data-testid="cq-row"]');
    await expect(rows.first()).toBeVisible();
    expect(await rows.count()).toBeLessThan(120);
    const scroller = page.getByTestId('lifecycle-route');
    for (let i = 0; i < 6; i++) {
      await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await page.waitForTimeout(150);
    }
    await expect(page.locator('[data-testid^="chat-row-arch-"]').last()).toBeAttached();
    const last = await page
      .locator('[data-testid^="chat-row-arch-"]')
      .last()
      .getAttribute('data-testid');
    expect(Number(last?.replace('chat-row-arch-', ''))).toBeGreaterThan(300);
    expect(await rows.count()).toBeLessThan(120);
  });

  test('select all, take two back, and the bulk acts on every other chat', async ({ page }) => {
    await page.goto(ARCHIVED_VIEW);
    await expect(total(page)).toContainText('2,395');
    const checks = page.getByTestId('cq-check');
    await checks.nth(0).check();
    await page.getByTestId('cq-select-all').click();
    await expect(page.getByTestId('cq-bulk-count')).toHaveText(
      `${ARCHIVED.toLocaleString('en-GB')} selected`,
    );
    await checks.nth(0).uncheck();
    await checks.nth(1).uncheck();
    await expect(page.getByTestId('cq-bulk-count')).toHaveText(
      `${(ARCHIVED - 2).toLocaleString('en-GB')} selected`,
    );
    await shot(page, '4-select-all-bulk-bar');
    await page.getByTestId('cq-bulk-unarchive').click();
    await expect(total(page)).toHaveText('2 chats');
    await expect(page.getByTestId('cq-bulk')).toHaveCount(0);
    expect(await server(page)).toBe(N);
  });

  test('chats that moved while selecting are never acted on unseen', async ({ page }) => {
    await page.goto(ARCHIVED_VIEW);
    await expect(total(page)).toContainText('2,395');
    await page.getByTestId('cq-check').nth(0).check();
    await page.getByTestId('cq-select-all').click();
    await page.evaluate(() =>
      (window as never as { __chatsServer: Server }).__chatsServer.unarchive(3),
    );
    await expect(total(page)).toHaveText(`${(ARCHIVED - 3).toLocaleString('en-GB')} chats`);
    await page.getByTestId('cq-bulk-delete').click();
    await expect(page.getByTestId('cq-bulk-count')).toHaveText(
      `The list changed: ${(ARCHIVED - 3).toLocaleString('en-GB')} now selected`,
    );
    // Nothing was deleted by the refused request.
    expect(await server(page)).toBe(N);
    await page.getByTestId('cq-bulk-delete').click();
    await expect(total(page)).toHaveText('0 chats');
    expect(await server(page)).toBe(N - (ARCHIVED - 3));
  });

  test('chats another surface moved are refetched, list and sidebar count alike', async ({
    page,
  }) => {
    await page.goto(ARCHIVED_VIEW);
    await expect(total(page)).toContainText('2,395');
    await expect(page.getByTestId('archived-toggle')).toHaveAttribute('title', /Archived · 2395/);
    await page.evaluate(() =>
      (window as never as { __chatsServer: Server }).__chatsServer.unarchive(40),
    );
    await expect(total(page)).toHaveText(`${(ARCHIVED - 40).toLocaleString('en-GB')} chats`);
    await expect(page.getByTestId('archived-toggle')).toHaveAttribute(
      'title',
      new RegExp(`Archived · ${ARCHIVED - 40}`),
    );
  });

  test('Show on a hidden chat takes it out of the Hidden view', async ({ page }) => {
    await page.goto(ARCHIVED_VIEW.replace('/lifecycle/archived', '/lifecycle/hidden'));
    await expect(total(page)).toHaveText(`${HIDDEN} chats`);
    const row = page.getByTestId('cq-row').first();
    await row.hover();
    await row.locator('[data-testid^="show-btn-"]').click();
    await expect(total(page)).toHaveText(`${HIDDEN - 1} chats`);
    await expect(page.getByTestId('cq-check').first()).toBeVisible();
  });

  test('the sidebar icons open the views, and the open one is marked', async ({ page }) => {
    await page.goto(`/app/dev-harness.html?chat=chat_bus&chats=${N}`);
    await page.getByTestId('hidden-toggle').click();
    await expect(page.getByTestId('lifecycle-route-hidden')).toBeVisible();
    await expect(page.getByTestId('hidden-toggle')).toHaveClass(/active/);
    await expect(page.getByTestId('archived-toggle')).not.toHaveClass(/active/);
    await page.getByTestId('archived-toggle').click();
    await expect(page.getByTestId('lifecycle-route-archived')).toBeVisible();
    await expect(page.getByTestId('archived-toggle')).toHaveClass(/active/);
  });

  test('screenshots: the Archived view with a filter, chips and groups', async ({ page }) => {
    test.skip(!SHOTS, 'only when LIFECYCLE_SHOTS names a directory');
    await page.goto(ARCHIVED_VIEW);
    await expect(total(page)).toContainText('2,395');
    await pickFilter(page, 'folders');
    await page.getByTestId('cq-filter-popup').getByLabel('patch').check();
    await page.keyboard.press('Escape');
    await pickFilter(page, 'archivedAt');
    await page.getByTestId('cq-pick-year').click();
    await page.keyboard.press('Escape');
    await page.getByTestId('cq-check').nth(1).check();
    await shot(page, '1-archived-filters-chips-groups');
  });
});
