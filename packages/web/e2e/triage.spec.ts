import { test, expect, type Page } from '@playwright/test';
import { shownByGroup } from './support/layout';

// Triage (spec/14 § Triage): every waiting chat on one page as a card with the
// chat's own composer. Real browser + real CSS, at desktop and phone width.
const HARNESS = '/app/dev-harness.html?route=/triage&ws=fake';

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
  test.describe(`triage — ${label}`, () => {
    test.use({ viewport: size });

    test.beforeEach(async ({ page }) => {
      await page.goto(HARNESS);
      await page.evaluate(() => localStorage.removeItem('patch.triage.handled'));
    });

    test('shows every waiting chat at once, formatted, each with the full composer', async ({
      page,
    }) => {
      await seed(page, [
        ['t_a', 'first chat', 10],
        ['t_b', 'second chat', 20],
      ]);
      const cards = page.getByTestId('triage-card');
      await expect(cards).toHaveCount(2);
      await expect(page.getByTestId('triage-title')).toHaveText(['first chat', 'second chat']);
      // No count and no reason chip: the cards are the count (spec/14 § Triage).
      await expect(page.getByTestId('triage-count')).toHaveCount(0);
      await expect(page.getByTestId('triage-reason')).toHaveCount(0);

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
      await expect(page.getByTestId('triage-card')).toHaveCount(1);
      await expect(page.getByTestId('triage-title')).toHaveText(['second chat']);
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
      await page.locator('[data-chat-id="t_b"]').getByTestId('triage-mark-read').click();
      await expect(page.getByTestId('triage-empty')).toHaveText('Nothing waiting.');
    });

    test('a long message is clamped with a way to read the rest', async ({ page }) => {
      const long = Array.from({ length: 30 }, (_, i) => `${i + 1}. line ${i + 1}`).join('\n');
      await seed(page, [['t_a', 'long chat', 10, long]]);
      const body = page.locator('[data-chat-id="t_a"] .content.md');
      const clamped = (await body.boundingBox())!.height;
      await page.getByTestId('triage-expand').click();
      await expect.poll(async () => (await body.boundingBox())!.height).toBeGreaterThan(clamped);
      await expect(page.getByText('line 30')).toBeVisible();
    });

    test('nothing overflows the card at this width', async ({ page }) => {
      await seed(page, [['t_a', 'first chat', 10]]);
      const card = page.getByTestId('triage-card');
      const box = (await card.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(size.width);
      const send = card.getByTestId('composer').locator('button').last();
      const sb = (await send.boundingBox())!;
      expect(sb.x + sb.width).toBeLessThanOrEqual(box.x + box.width);
    });
  });
}

test.describe('triage — opening a chat', () => {
  test.use({ viewport: { width: 1600, height: 900 } });

  test('↗ opens the chat beside the Triage list, which stays on screen', async ({ page }) => {
    await page.goto(HARNESS);
    await page.evaluate(() => localStorage.removeItem('patch.triage.handled'));
    await seed(page, [
      ['t_a', 'first chat', 10],
      ['t_b', 'second chat', 20],
    ]);
    await page.locator('[data-chat-id="t_a"]').getByTestId('triage-open').click();
    await expect(page.getByTestId('triage-route')).toBeVisible();
    // The chat opened in a group of its own beside the list.
    // Its composer is the one not inside a card.
    await expect(page.getByTestId('composer')).toHaveCount(3);
    // Reading it there marks it read, but its card stays to be answered.
    await expect(page.getByTestId('triage-title')).toHaveText(['first chat', 'second chat']);
    // A second ↗ reuses the same space beside rather than adding another group.
    const groups = (): Promise<unknown> => shownByGroup(page);
    await expect.poll(groups).toEqual(['triage', 'chat:t_a']);
    await page.locator('[data-chat-id="t_b"]').getByTestId('triage-open').click();
    await expect.poll(groups).toEqual(['triage', 'chat:t_b']);
    await expect(page.getByTestId('triage-route')).toBeVisible();

    // The sidebar's Triage link, with the chat beside focused, brings the same
    // Triage forward rather than opening a second one over the chat.
    await page.getByTestId('nav-triage').click();
    await expect(page.getByTestId('triage-route')).toHaveCount(1);
    await expect.poll(groups).toEqual(['triage', 'chat:t_b']);
  });
});

test.describe('triage — sidebar', () => {
  test('the Triage link stops being lit once New chat is open', async ({ page }) => {
    await page.goto(HARNESS);
    await expect(page.getByTestId('nav-triage')).toHaveClass(/active/);
    await page.getByTestId('new-chat-fab').click();
    await expect(page.getByTestId('triage-route')).toHaveCount(0);
    await expect(page.getByTestId('nav-triage')).not.toHaveClass(/active/);
  });

  test('is not in the sidebar while its switch is off', async ({ page }) => {
    await page.goto('/app/dev-harness.html?route=/jobs&ws=fake&triage=off');
    await expect(page.getByTestId('nav-jobs')).toBeVisible();
    await expect(page.getByTestId('nav-triage')).toHaveCount(0);
  });
});
