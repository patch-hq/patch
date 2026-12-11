import { test, expect } from '@playwright/test';
import { chordLabel } from './support/keyboard.js';

// spec/14 § Sidebar → Put away, spec/04 § Section counts.
//
// The put-away views are the second group in the sidebar's view menu, each with
// its label and count drawn on the row.
import { putAwayEntry } from './sidebarView';

const HARNESS = '/app/dev-harness.html?chat=chat_bus';

const COUNTS = { hidden: 5, archived: 12, snoozed: 3, deleted: 1, automations: 7 } as const;

type Section = keyof typeof COUNTS;
const SECTIONS = Object.keys(COUNTS) as Section[];

function label(id: Section): string {
  return id[0]!.toUpperCase() + id.slice(1);
}

// What the entry reads: its label, then its count when one is known.
function expectedText(id: Section, count: number | null): string {
  return count === null ? label(id) : `${label(id)}${count}`;
}

async function stubCounts(
  page: import('@playwright/test').Page,
  counts: Record<Section, number> = COUNTS,
): Promise<void> {
  await page.route('**/api/chats/counts', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(counts),
    }),
  );
}

test.describe('Sidebar section counts, put-away menu', () => {
  test('every entry carries its label and count, from the server', async ({ page }) => {
    await stubCounts(page);
    await page.goto(HARNESS);
    await expect(page.getByTestId('sidebar')).toBeVisible();

    for (const id of SECTIONS) {
      // Nothing has been opened, so nothing has been fetched: these numbers
      // cannot have come from a rendered list.
      await expect(page.getByTestId(`${id}-section`)).toHaveCount(0);
      const entry = await putAwayEntry(page, id);
      await expect(entry).toBeVisible();
      await expect(entry).toHaveText(expectedText(id, COUNTS[id]));
    }
    await expect(await putAwayEntry(page, 'archived')).toHaveAttribute(
      'title',
      `Archived (${chordLabel('A', { shift: true })})`,
    );
  });

  test('a four-digit count is exactly what the entry reports, however long', async ({ page }) => {
    await stubCounts(page, { hidden: 0, archived: 4821, snoozed: 0, deleted: 0, automations: 0 });
    await page.goto(HARNESS);
    await expect(await putAwayEntry(page, 'archived')).toHaveText('Archived4821');
  });

  test('the count refreshes when the server says chats moved, without a reload', async ({
    page,
  }) => {
    // A total fetched once at boot is wrong the moment anything is archived.
    // The refetch is driven by the server's `chats.moved`.
    let served = 0;
    await page.route('**/api/chats/counts', (route) => {
      served += 1;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          hidden: 5,
          archived: served === 1 ? 12 : 13,
          snoozed: 3,
          deleted: 1,
          automations: 7,
        }),
      });
    });
    await page.goto(HARNESS);
    await expect(await putAwayEntry(page, 'archived')).toHaveText('Archived12');

    // The server says chats moved, whichever surface moved them.
    await page.evaluate(() => (window as unknown as { __chatsMoved: () => void }).__chatsMoved());

    await expect(await putAwayEntry(page, 'archived')).toHaveText('Archived13');
  });

  test('a failed counts request draws no number at all, never a 0', async ({ page }) => {
    // NO FALLBACK: `0` is a real value here, so a request that failed must not be
    // rendered as one. No number reads as "not known yet"; a `0` would read as
    // "nothing in there" and stop the user opening a full section.
    await page.route('**/api/chats/counts', (route) => route.fulfill({ status: 500, body: '{}' }));
    await page.goto(HARNESS);
    await expect(page.getByTestId('sidebar')).toBeVisible();

    for (const id of SECTIONS) {
      await expect(await putAwayEntry(page, id)).toHaveText(expectedText(id, null));
    }
    // The entry itself is untouched and still opens its view.
    await (await putAwayEntry(page, 'archived')).click();
    await expect(page.getByTestId('lifecycle-route-archived')).toBeVisible();
  });

  test('a malformed body is treated as no answer, not as zero', async ({ page }) => {
    await page.route('**/api/chats/counts', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        // `deleted` missing entirely — the shape a partial server rollout gives.
        body: JSON.stringify({ hidden: 0, archived: 4, snoozed: 1, automations: 0 }),
      }),
    );
    await page.goto(HARNESS);
    await expect(page.getByTestId('sidebar')).toBeVisible();

    // All five are withheld, not just the bad one: a body that shape cannot be
    // trusted for the fields that happen to have parsed.
    for (const id of SECTIONS) {
      await expect(await putAwayEntry(page, id)).toHaveText(expectedText(id, null));
    }
  });
});
