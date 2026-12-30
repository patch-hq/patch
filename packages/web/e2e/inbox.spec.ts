import { test, expect, type Page } from '@playwright/test';
import { shownByPane } from './support/layout';

// The Inbox (spec/14 § Inbox): every decision and waiting chat in one list, one
// at a time or all unfolded. Real browser + real CSS, at desktop and phone width.
const HARNESS = '/app/dev-harness.html?route=/inbox&ws=fake';
const DEMO = `${HARNESS}&inbox=demo`;

/** Open the Inbox as a device that has used it before, showing every item. */
async function openAll(page: Page, url = HARNESS): Promise<void> {
  await page.addInitScript(() => localStorage.setItem('patch.inbox.mode', 'all'));
  await page.goto(url);
  await page.evaluate(() => localStorage.removeItem('patch.inbox.handled'));
}

type Store = {
  getState: () => {
    chats: Record<string, unknown>;
    timelines: Record<string, unknown>;
    hydrate: (rows: unknown[]) => void;
  };
  setState: (s: unknown) => void;
};

const MARKDOWN =
  'Found it.\n\n## Options\n\n- **fix the refresh**\n- move it to the store\n\nWhich one?';

async function seed(page: Page, ids: [string, string, number, string?][]): Promise<void> {
  await page.waitForFunction(() => (window as unknown as { __store?: Store }).__store);
  await page.evaluate(
    ({ list, md }) => {
      const store = (window as unknown as { __store: Store }).__store;
      // Through `hydrate`, as the server list arrives, so every row has the
      // full shape the chat view expects; then mark each finished and unread.
      store.getState().hydrate(
        list.map(([id, name, at]) => ({
          chatId: id,
          hostId: 'd1',
          permissionMode: 'auto',
          name,
          folder: '/home/tom/projects/portfolio',
          chatStatus: { state: 'idle', since: 0 },
          status: 'active',
          pinned: false,
          pinnedAt: null,
          disabled: false,
          lastUpdated: at,
          lastActivityAt: at,
        })),
      );
      const chats = { ...store.getState().chats };
      const timelines: Record<string, unknown> = {};
      for (const [id, , , text] of list) {
        chats[id] = { ...(chats[id] as object), lastSeq: 5, lastMessageSeq: 5, readSeq: 1 };
        timelines[id] = [{ kind: 'message', role: 'assistant', content: text ?? md, seq: 3 }];
      }
      store.setState({ chats, timelines });
    },
    { list: ids, md: MARKDOWN },
  );
}

async function reply(page: Page, chatId: string, text: string): Promise<void> {
  const input = page.locator(`[data-chat-id="${chatId}"] [data-testid="composer-input"]`);
  await input.fill(text);
  await input.press('Enter');
}

for (const [label, size] of [
  ['desktop', { width: 1280, height: 800 }],
  ['phone', { width: 412, height: 900 }],
] as const) {
  test.describe(`inbox — ${label}`, () => {
    test.use({ viewport: size });

    test.beforeEach(async ({ page }) => {
      await openAll(page);
    });

    test('shows every waiting chat at once, formatted, each with the full composer', async ({
      page,
    }) => {
      await seed(page, [
        ['t_a', 'first chat', 10],
        ['t_b', 'second chat', 20],
      ]);
      const cards = page.getByTestId('inbox-card');
      await expect(cards).toHaveCount(2);
      await expect(page.getByTestId('inbox-title')).toHaveText(['first chat', 'second chat']);
      await expect(page.getByTestId('inbox-count')).toHaveText('2');

      // Markdown is drawn as the chat draws it: bullets and a bold heading.
      const first = cards.first();
      const li = first.locator('.content.md li').first();
      await expect(li).toBeVisible();
      expect(await li.evaluate((n) => getComputedStyle(n).listStyleType)).toBe('disc');
      const h2 = first.locator('.content.md h2');
      expect(Number(await h2.evaluate((n) => getComputedStyle(n).fontWeight))).toBeGreaterThan(500);

      // A minimal composer: the input and send on one row, with no call, model
      // or context controls.
      for (const card of await cards.all()) {
        await expect(card.getByTestId('composer-input')).toBeVisible();
        await expect(card.getByTestId('composer')).toBeVisible();
        await expect(card.locator('.composer-settings')).toHaveCount(0);
      }
      // The first card has the cursor on a desktop; on a phone that would
      // raise the keyboard over the list, so nothing takes it.
      if (label === 'desktop') await expect(first.getByTestId('composer-input')).toBeFocused();
      else await expect(first.getByTestId('composer-input')).not.toBeFocused();
    });

    test('a reply leaves the card, goes to its chat, and the cursor moves to the next', async ({
      page,
    }) => {
      await seed(page, [
        ['t_a', 'first chat', 10],
        ['t_b', 'second chat', 20],
      ]);
      await reply(page, 't_a', 'go ahead');
      await expect(page.getByTestId('inbox-card')).toHaveCount(1);
      await expect(page.getByTestId('inbox-title')).toHaveText(['second chat']);
      await expect(
        page.locator('[data-chat-id="t_b"] [data-testid="composer-input"]'),
      ).toBeFocused();
      await expect
        .poll(async () =>
          page.evaluate(() =>
            JSON.stringify((window as unknown as { __wsSent: unknown[] }).__wsSent),
          ),
        )
        .toContain('go ahead');
      const sent = await page.evaluate(() =>
        (
          window as unknown as { __wsSent: { type: string; chatId?: string; message?: string }[] }
        ).__wsSent.filter((e) => e.type === 'chat.input'),
      );
      expect(sent).toContainEqual(expect.objectContaining({ chatId: 't_a', message: 'go ahead' }));

      // Mark read clears the last one without sending anything.
      await page.locator('[data-chat-id="t_b"]').getByTestId('inbox-mark-read').click();
      await expect(page.getByTestId('inbox-empty')).toHaveText('Nothing waiting.');
    });

    test('a long message is shown in full', async ({ page }) => {
      const long = Array.from({ length: 30 }, (_, i) => `${i + 1}. line ${i + 1}`).join('\n');
      await seed(page, [['t_a', 'long chat', 10, long]]);
      const card = (await page.getByTestId('inbox-card').boundingBox())!;
      const last = (await page.getByText('line 30').boundingBox())!;
      expect(last.y + last.height).toBeLessThan(card.y + card.height);
    });

    test('a list longer than the chats kept in memory keeps every message', async ({ page }) => {
      const list = Array.from({ length: 40 }, (_, i): [string, string, number] => [
        `t_${i}`,
        `chat ${i}`,
        i + 1,
      ]);
      await seed(page, list);
      await expect(page.getByTestId('inbox-card')).toHaveCount(40);
      // Each chat's history arrives once its card has opened it.
      await page.evaluate(
        (ids) => {
          const store = (
            window as unknown as { __store: { getState(): { applyEvent(e: unknown): void } } }
          ).__store;
          for (const chatId of ids)
            store.getState().applyEvent({
              type: 'chat.message',
              chatId,
              seq: 6,
              role: 'assistant',
              content: `Answer from ${chatId}`,
            });
        },
        list.map(([id]) => id),
      );
      await expect(page.getByText(/^Answer from t_/)).toHaveCount(40);
    });

    test('one at a time shows the oldest, and answering brings the next', async ({ page }) => {
      await seed(page, [
        ['t_a', 'first chat', 10],
        ['t_b', 'second chat', 20],
      ]);
      await page.getByTestId('inbox-mode-one').click();
      await expect(page.getByTestId('inbox-title')).toHaveText(['first chat']);
      await expect(page.getByTestId('inbox-count')).toHaveText('1 of 2');
      await page.getByTestId('inbox-next').click();
      await expect(page.getByTestId('inbox-title')).toHaveText(['second chat']);
      await page.getByTestId('inbox-prev').click();
      await reply(page, 't_a', 'go ahead');
      await expect(page.getByTestId('inbox-title')).toHaveText(['second chat']);
      await expect(page.getByTestId('inbox-count')).toHaveText('1 of 1');
    });

    test('decisions and reports are in the same list; a report goes once read', async ({
      page,
    }) => {
      const done: unknown[] = [];
      await page.route('**/api/reports/done', async (route) => {
        done.push(route.request().postDataJSON());
        await route.fulfill({ json: { done: ['r-email'] } });
      });
      await openAll(page, DEMO);
      const email = page.locator('.inbox-card', { has: page.getByTestId('inbox-report-r-email') });
      // Every chat of the harness unfolds in full on this page: ten seconds of drawing on a CI runner.
      await expect(email.locator('.md li')).toHaveCount(3, { timeout: 40_000 });
      // The harness holds other decision cards (a form's); this one is the shopping list's.
      const decision = page
        .getByTestId('decision-card')
        .filter({ has: page.getByTestId('inbox-title').filter({ hasText: 'christmas shopping list' }) });
      await expect(decision).toHaveCount(1);
      // A decision lines up with the other cards, and nothing spills out of either.
      const [a, b] = [(await email.boundingBox())!, (await decision.boundingBox())!];
      expect([b.x, b.width]).toEqual([a.x, a.width]);
      expect(a.x + a.width).toBeLessThanOrEqual(size.width);
      expect(await email.evaluate((n) => n.scrollWidth > n.clientWidth + 1)).toBe(false);
      await email.getByTestId('inbox-mark-read').click();
      await expect(email).toHaveCount(0);
      expect(done).toEqual([{ chatId: 'chat_artifact' }]);
    });

    test('nothing overflows the card at this width', async ({ page }) => {
      await seed(page, [['t_a', 'first chat', 10]]);
      const card = page.getByTestId('inbox-card');
      const box = (await card.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(size.width);
      const send = card.getByTestId('composer').locator('button').last();
      const sb = (await send.boundingBox())!;
      expect(sb.x + sb.width).toBeLessThanOrEqual(box.x + box.width);
    });
  });
}

test.describe('inbox — opening a chat', () => {
  test.use({ viewport: { width: 1600, height: 900 } });

  test('↗ opens the chat beside the Inbox list, which stays on screen', async ({ page }) => {
    await openAll(page);
    await seed(page, [
      ['t_a', 'first chat', 10],
      ['t_b', 'second chat', 20],
    ]);
    await page.locator('[data-chat-id="t_a"]').getByTestId('inbox-open').click();
    await expect(page.getByTestId('inbox-route')).toBeVisible();
    // The chat opened beside the list, in the same group.
    // Its composer is the one not inside a card.
    await expect(page.getByTestId('composer')).toHaveCount(3);
    // Reading it there marks it read, but its card stays to be answered.
    await expect(page.getByTestId('inbox-title')).toHaveText(['first chat', 'second chat']);
    // A second ↗ reuses the same space beside rather than splitting again.
    const onScreen = (): Promise<unknown> => shownByPane(page);
    await expect.poll(onScreen).toEqual(['inbox', 'chat:t_a']);
    await page.locator('[data-chat-id="t_b"]').getByTestId('inbox-open').click();
    await expect.poll(onScreen).toEqual(['inbox', 'chat:t_b']);
    await expect(page.getByTestId('inbox-route')).toBeVisible();

    // The sidebar's Inbox link, with the chat beside focused, brings the same
    // Inbox forward rather than opening a second one over the chat.
    await page.getByTestId('nav-inbox').click();
    await expect(page.getByTestId('inbox-route')).toHaveCount(1);
    await expect.poll(onScreen).toEqual(['inbox', 'chat:t_b']);
  });
});

test.describe('inbox — sidebar', () => {
  test('the Inbox link stops being lit once New chat is open', async ({ page }) => {
    await page.goto(HARNESS);
    await expect(page.getByTestId('nav-inbox')).toHaveClass(/active/);
    await page.getByTestId('new-chat-fab').click();
    await expect(page.getByTestId('inbox-route')).toHaveCount(0);
    await expect(page.getByTestId('nav-inbox')).not.toHaveClass(/active/);
  });

  test('is not in the sidebar while its switch is off', async ({ page }) => {
    await page.goto('/app/dev-harness.html?route=/jobs&ws=fake&inbox=off');
    await expect(page.getByTestId('nav-jobs')).toBeVisible();
    await expect(page.getByTestId('nav-inbox')).toHaveCount(0);
  });
});

test('an address saved for a page it replaced opens it', async ({ page }) => {
  await page.goto('/app/dev-harness.html?route=/triage&ws=fake');
  await expect(page.getByTestId('inbox-list')).toBeVisible();
});

test('says it is off without the experimental switch', async ({ page }) => {
  await page.goto(`${HARNESS}&inbox=off`);
  await expect(page.getByTestId('inbox-off')).toBeVisible();
});

test.describe('inbox — answering a card', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('its own field answers through the same send path as the composer', async ({ page }) => {
    await page.route('**/api/hooks/check', (r) =>
      r.fulfill({ json: { decision: 'allow', results: [] } }),
    );
    await openAll(page, DEMO);
    const card = page
      .getByTestId('decision-card')
      .filter({ has: page.getByTestId('decision-yes') })
      .first();
    await card.getByTestId('decision-note').fill('ask for Friday');
    await expect(card.getByTestId('decision-note')).toHaveAttribute(
      'placeholder',
      'Type another answer',
    );
    await card.getByTestId('decision-yes').click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          (
            window as unknown as {
              __outbox: { turns(): { text: string; answers?: unknown }[] };
            }
          ).__outbox
            .turns()
            .map((t) => ({ text: t.text, answers: t.answers })),
        ),
      )
      .toEqual([{ text: 'ask for Friday', answers: { decisionId: 'd-yesno', picks: ['Yes'] } }]);
  });
});
