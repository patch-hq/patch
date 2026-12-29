import { test, expect } from '@playwright/test';
import { searchField } from './sidebarView';
import type { Page, Route } from '@playwright/test';

// The sidebar's global chat search (spec/03 § Chat search) in a real browser,
// against the dev harness with `/api/chats/search` stubbed: the field takes the
// wordmark's place, results replace everything else in the sidebar with chips
// and highlighted matches, a chip leaves a group out, a failure is shown, and a
// result opens its chat scrolled to — and ringing — the matched message.

const HARNESS = '/app/dev-harness.html?chat=chat_md';
const HOUR = 3_600_000;

function searchBody(query: string): unknown {
  return {
    query,
    hits: [
      {
        chatId: 'chat_scroll',
        hostId: 'd1',
        name: 'scroll-fixture',
        preview: null,
        folder: '/home/tom/projects/bus',
        status: 'active',
        section: 'folders',
        pinned: false,
        snoozedUntil: null,
        lastUpdated: Date.now() - HOUR,
        jobId: null,
        nameMatch: false,
        nameHighlights: [],
        messageMatches: 2,
        snippet: {
          text: 'history line 5 — lorem ipsum dolor sit amet',
          highlights: [[17, 22]],
          role: 'assistant',
          seq: 5,
          createdAt: Date.now() - 2 * HOUR,
        },
      },
      {
        chatId: 'chat_md',
        hostId: 'd1',
        name: 'lorem notes',
        preview: null,
        folder: '/home/tom/projects/portfolio',
        status: 'archived',
        section: 'archived',
        pinned: false,
        snoozedUntil: null,
        lastUpdated: Date.now() - 5 * HOUR,
        jobId: 'job_x',
        nameMatch: true,
        nameHighlights: [[0, 5]],
        messageMatches: 0,
        snippet: null,
      },
    ],
    total: 2,
    nextOffset: null,
    counts: { active: 1, snoozed: 0, archived: 1, hidden: 0 },
    indexing: null,
    hosts: [],
  };
}

async function stubSearch(
  page: Page,
  handler: (route: Route, q: string) => unknown,
): Promise<void> {
  await page.route('**/api/chats/search**', (route) => {
    const q = new URL(route.request().url()).searchParams.get('q') ?? '';
    return handler(route, q) as Promise<void>;
  });
}

test.describe('sidebar chat search', () => {
  test('opens in the brand row, in place of the wordmark, and moves nothing below it', async ({
    page,
  }) => {
    await page.goto(HARNESS);
    await page.locator('.sb-row').first().waitFor();
    const brand = page.locator('.sb-brand');
    const newChat = page.getByTestId('sb-new-row');
    const before = { brand: (await brand.boundingBox())!, newChat: (await newChat.boundingBox())! };
    const field = (await (await searchField(page)).boundingBox())!;
    const after = { brand: (await brand.boundingBox())!, newChat: (await newChat.boundingBox())! };
    // Inside the brand row, which keeps its height, so New chat stays put.
    expect(field.y).toBeGreaterThanOrEqual(after.brand.y);
    expect(field.y + field.height).toBeLessThanOrEqual(after.brand.y + after.brand.height);
    expect(Math.abs(after.brand.height - before.brand.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(after.newChat.y - before.newChat.y)).toBeLessThanOrEqual(1);
    // Wide enough to show its placeholder in full.
    const fits = await (
      await searchField(page)
    ).evaluate((el) => {
      const input = el as HTMLInputElement;
      const cs = getComputedStyle(input);
      const probe = document.createElement('span');
      probe.style.font = cs.font;
      probe.style.position = 'absolute';
      probe.style.whiteSpace = 'nowrap';
      probe.textContent = input.placeholder;
      document.body.appendChild(probe);
      const need = probe.getBoundingClientRect().width;
      probe.remove();
      const have = input.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      return need <= have;
    });
    expect(fits).toBe(true);
  });

  test('results replace the sidebar with chips, highlights and meta', async ({ page }) => {
    await stubSearch(page, (route, q) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(searchBody(q)),
      }),
    );
    await page.goto(HARNESS);
    await page.locator('.sb-row').first().waitFor();

    await (await searchField(page)).fill('lorem');
    const hits = page.getByTestId('chat-search-hit');
    await expect(hits).toHaveCount(2);
    // Only the field, the chips and the results are left.
    await expect(page.getByTestId('chat-row-chat_bus')).toHaveCount(0);
    await expect(page.getByTestId('sb-lifecycle')).toHaveCount(0);
    await expect(page.getByTestId('sb-new-row')).toHaveCount(0);
    await expect(page.getByTestId('chat-search-chip-archived')).toHaveText('Archived1');

    const first = hits.nth(0);
    await expect(first.locator('.sr-snip mark')).toHaveText('lorem');
    await expect(first.locator('.sr-meta')).toHaveText('bus · 2 matches');
    await expect(hits.nth(1).locator('.sr-meta')).toHaveText('portfolio · Archived');

    // The mark is a visible tint, not the browser's yellow.
    const bg = await first.locator('mark').evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg).not.toBe('rgb(255, 255, 0)');
    expect(bg).not.toBe('rgba(0, 0, 0, 0)');

    // Clearing the field brings the list back.
    await (await searchField(page)).fill('');
    await expect(page.getByTestId('chat-row-chat_bus')).toBeVisible();
  });

  test('a result opens its chat at the matched message and rings it', async ({ page }) => {
    await stubSearch(page, (route, q) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(searchBody(q)),
      }),
    );
    await page.goto(HARNESS);
    await page.locator('.sb-row').first().waitFor();
    await (await searchField(page)).fill('lorem');
    const hit = page.locator('[data-testid="chat-search-hit"][data-chat-id="chat_scroll"]');
    await expect(hit).toHaveAttribute('href', /\/chats\/chat_scroll\?seq=5$/);
    await hit.click();

    const target = page.locator('.chat-stream [data-testid="msg"][data-seq="5"]');
    await expect(target).toHaveClass(/msg-jump-target/);
    // Pressing a result leaves the search as it was.
    await expect(await searchField(page)).toHaveValue('lorem');
    await expect(page.getByTestId('chat-search-results')).toHaveCount(1);

    // Positioned in the middle of the stream, not left at the latest message.
    // Polled: the jump lands over a few frames after the ring appears, and a
    // single read on a slow runner caught it still at the bottom. The check
    // below that it then STAYS put is what rules out a passing glimpse.
    await expect(async () => {
      const geo = await page.evaluate(() => {
        const stream = document.querySelector('.chat-stream') as HTMLElement;
        const el = stream.querySelector('[data-seq="5"]') as HTMLElement;
        const s = stream.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        return {
          top: r.top - s.top,
          bottom: s.bottom - r.bottom,
          height: s.height,
          atBottom: stream.scrollTop + stream.clientHeight >= stream.scrollHeight - 50,
        };
      });
      expect(geo.atBottom).toBe(false);
      expect(geo.top).toBeGreaterThan(0);
      expect(geo.bottom).toBeGreaterThan(0);
      // Roughly centred.
      expect(Math.abs(geo.top - geo.bottom)).toBeLessThan(geo.height * 0.25);
    }).toPass();

    // It stays put (follow is off) and the ring fades.
    await expect(target).not.toHaveClass(/msg-jump-target/, { timeout: 5000 });
    const still = await page.evaluate(() => {
      const stream = document.querySelector('.chat-stream') as HTMLElement;
      return stream.scrollTop + stream.clientHeight >= stream.scrollHeight - 50;
    });
    expect(still).toBe(false);
  });

  test('a failed search shows its error row', async ({ page }) => {
    await stubSearch(page, (route) =>
      route.fulfill({
        status: 502,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'bad gateway' }),
      }),
    );
    await page.goto(HARNESS);
    await page.locator('.sb-row').first().waitFor();
    await (await searchField(page)).fill('lorem');
    await expect(page.getByTestId('chat-search-error')).toHaveText(/^Search failed\s*Retry$/); // the row says only that (#2462); the server's reason is not shown
    await expect(page.getByTestId('chat-search-hit')).toHaveCount(0);
  });

  test('only the latest query renders when an older answer arrives last', async ({ page }) => {
    // The first query is held until the second has answered, then released.
    let releaseFirst: (() => void) | null = null;
    await stubSearch(page, async (route, q) => {
      if (q === 'lor') {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      const body = searchBody(q) as { hits: Array<{ chatId: string }> };
      if (q === 'lor') body.hits = [body.hits[0]!];
      else body.hits = [body.hits[1]!];
      // The app aborts the superseded request, so fulfilling it may be refused.
      await route
        .fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(body),
        })
        .catch(() => undefined);
    });
    await page.goto(HARNESS);
    await page.locator('.sb-row').first().waitFor();
    const field = await searchField(page);
    await field.fill('lor');
    await expect.poll(() => releaseFirst !== null).toBe(true);
    await field.fill('lorem');
    await expect(page.getByTestId('chat-search-hit')).toHaveCount(1);
    await expect(page.getByTestId('chat-search-hit')).toHaveAttribute('data-chat-id', 'chat_md');
    (releaseFirst as unknown as () => void)();
    // Give the stale answer every chance to land; it must not replace the list.
    await page.waitForTimeout(500);
    await expect(page.getByTestId('chat-search-hit')).toHaveCount(1);
    await expect(page.getByTestId('chat-search-hit')).toHaveAttribute('data-chat-id', 'chat_md');
  });

  test('the sort menu opens under its button inside the sidebar and re-asks in that order', async ({
    page,
  }) => {
    const sorts: string[] = [];
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    await stubSearch(page, async (route, q) => {
      const params = new URL(route.request().url()).searchParams;
      sorts.push(`${params.get('sort')} ${params.get('dir')}`);
      await held;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(searchBody(q)),
      });
    });
    await page.goto(HARNESS);
    await page.locator('.sb-row').first().waitFor();
    await (await searchField(page)).fill('lorem');
    const trigger = page.getByTestId('cq-sort-trigger');
    await expect(trigger).toHaveText('Relevance');
    await trigger.click();
    const expectUnderButton = async (): Promise<void> => {
      const popup = (await page.getByTestId('cq-sort-popup').boundingBox())!;
      const button = (await trigger.boundingBox())!;
      expect(Math.abs(popup.y - (button.y + button.height + 4))).toBeLessThanOrEqual(1);
      expect(Math.abs(popup.x + popup.width - (button.x + button.width))).toBeLessThanOrEqual(1);
      expect(popup.x).toBeGreaterThanOrEqual(0);
    };
    await expectUnderButton();
    const before = (await trigger.boundingBox())!;
    // The counts widen the chips, which moves the button while its menu is open.
    answer();
    await expect(page.getByTestId('chat-search-chip-archived')).toHaveText('Archived1');
    expect((await trigger.boundingBox())!.y).toBeGreaterThan(before.y);
    await expectUnderButton();

    await page.getByTestId('cq-sort-updated').click();
    await expect(trigger).toHaveText('Updated, newest');
    await page.getByTestId('cq-dir-asc').click();
    await expect(trigger).toHaveText('Updated, oldest');
    await expectUnderButton();
    await expect.poll(() => sorts.at(-1)).toBe('updated asc');
    expect(sorts[0]).toBe('relevance desc');
  });

  test('a chip leaves its group out of the next search', async ({ page }) => {
    const excluded: (string | null)[] = [];
    await stubSearch(page, (route, q) => {
      excluded.push(new URL(route.request().url()).searchParams.get('exclude'));
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(searchBody(q)),
      });
    });
    await page.goto(HARNESS);
    await page.locator('.sb-row').first().waitFor();

    await (await searchField(page)).fill('lorem');
    await expect(page.getByTestId('chat-search-hit')).toHaveCount(2);
    expect(excluded).toEqual(['hidden']);

    await page.getByTestId('chat-search-chip-archived').click();
    await expect(page.getByTestId('chat-search-chip-archived')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect.poll(() => excluded).toEqual(['hidden', 'hidden,archived']);
  });
});
