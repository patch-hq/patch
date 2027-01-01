import { test, expect, type Page, type Locator } from '@playwright/test';

// The decision dock's room (spec/14 § Decision cards → Height): an open card takes at most half the space between the
// chat bar and the composer, its text scrolls inside it, its answers stay in view, and the wheel over it scrolls the
// card's text while there is more that way and the chat otherwise. Measured in a real browser with a real wheel.

const CHAT = 'chat_needs';

const SIZES = [
  { name: '1280x950', width: 1280, height: 950 },
  { name: '1280x560', width: 1280, height: 560 },
  { name: '390 wide', width: 390, height: 800 },
];

interface Seed {
  id: string;
  kind: 'yesno' | 'choice';
  title: string;
  context?: string;
  options?: string[];
}

const SHORT: Seed = { id: 'short', kind: 'yesno', title: 'Send the order email?' };
const PARAGRAPH =
  'The stock pot is back at **£64** and the shop will hold one until Friday if asked today. ' +
  'Two other stores had it for more, and the delivery date moves with the order. ';
const LONGEST: Seed = {
  id: 'long',
  kind: 'choice',
  title: 'T'.repeat(120),
  context: Array.from({ length: 12 }, () => PARAGRAPH)
    .join('\n\n')
    .slice(0, 2000),
  options: ['Make it visible and fix it', "Keep it hidden, I'll change the folder"],
};
const MANY: Seed = {
  id: 'many',
  kind: 'choice',
  title: 'Which of these should I do first?',
  context: PARAGRAPH,
  options: Array.from({ length: 8 }, (_, i) => `Option number ${i + 1}, worded at some length`),
};

interface SeedChat {
  id: string;
  cards: Seed[];
  messages?: number;
}

async function seedChats(page: Page, chats: SeedChat[]): Promise<void> {
  await page.goto(`/app/dev-harness.html?chat=${chats[0]!.id}`);
  await page.waitForFunction(() => '__store' in window && '__deckStore' in window);
  await page.evaluate((chats) => {
    const w = window as unknown as {
      __store: { getState(): { hydrate(rows: unknown[]): void; applyEvent(e: unknown): void } };
      __deckStore: { getState(): { received(c: string, s: unknown[], w: boolean): void } };
    };
    const rows = chats.map((c) => ({
      chatId: c.id,
      hostId: 'd1',
      permissionMode: 'auto',
      folder: '/home/me/projects/portfolio',
      name: `Chat ${c.id}`,
      status: 'active',
      pinned: false,
      pinnedAt: null,
      disabled: false,
      lastUpdated: Date.now(),
      lastActivityAt: Date.now(),
      decisions: c.cards.map((card, i) => ({ ...card, createdAt: i })),
      chatStatus: { state: 'waiting_for_user', since: 0, waitingOn: 'question' },
    }));
    w.__store.getState().hydrate(rows);
    for (const row of rows) {
      w.__deckStore.getState().received(row.chatId, row.decisions, false);
      for (let i = 0; i < 40; i++) {
        w.__store.getState().applyEvent({
          type: 'chat.message',
          chatId: row.chatId,
          seq: i + 1,
          ts: Date.now(),
          messageId: `m${i}`,
          role: 'assistant',
          content: `Message ${i + 1}. Checking the next thing on the list before I come back to you.`,
        });
      }
    }
  }, chats);
  await expect(page.getByTestId('decision-dock').first()).toBeVisible();
}

const seed = (page: Page, cards: Seed[]): Promise<void> => seedChats(page, [{ id: CHAT, cards }]);

const stream = (page: Page): Locator => page.getByTestId('chat-stream');
const dock = (page: Page): Locator => page.getByTestId('decision-dock');
const top = (l: Locator): Promise<number> => l.evaluate((n) => n.scrollTop);
const atBottom = (l: Locator): Promise<boolean> =>
  l.evaluate((n) => n.scrollHeight - n.scrollTop - n.clientHeight < 2);

async function open(page: Page): Promise<void> {
  await page.getByTestId('decision-fold').click();
  await expect(page.getByTestId('decision-card')).toBeVisible();
}

async function toBottom(page: Page): Promise<void> {
  await stream(page).evaluate((n) => (n.scrollTop = n.scrollHeight));
  await expect.poll(() => atBottom(stream(page))).toBe(true);
}

/** The card's height against half the room between the chat bar and the composer. */
async function measure(
  page: Page,
): Promise<{ card: number; room: number; foot: { top: number; bottom: number }; floor: number }> {
  return page.evaluate(() => {
    const q = (s: string): HTMLElement => document.querySelector<HTMLElement>(s)!;
    const bar = q('[data-testid="chat-head"]').getBoundingClientRect();
    const composer = q('[data-testid="composer"]').getBoundingClientRect();
    const foot = q('.dc-foot').getBoundingClientRect();
    return {
      card: q('[data-testid="decision-card"]').getBoundingClientRect().height,
      room: composer.top - bar.bottom,
      foot: { top: foot.top, bottom: foot.bottom },
      floor: composer.top,
    };
  });
}

for (const size of SIZES) {
  test.describe(`dock at ${size.name}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    for (const [label, card] of [
      ['a short card', SHORT],
      ['a card of the longest length', LONGEST],
      ['a card with many options', MANY],
    ] as const) {
      test(`${label}: keeps to its room, answers in view`, async ({ page }) => {
        await seed(page, [card]);
        await open(page);
        const m = await measure(page);
        expect(m.card).toBeLessThanOrEqual(size.width < 600 ? m.room : m.room / 2 + 1);
        // The answers sit inside the card and above the composer, never cut off below it.
        expect(m.foot.bottom).toBeLessThanOrEqual(m.floor);
        const answers = page.getByTestId('decision-answers');
        expect((await answers.boundingBox())!.height).toBeGreaterThan(0);
        // Two long answers and a title are more than half of a short window: there the answers scroll.
        if (card !== MANY && !(card === LONGEST && size.height < 600)) {
          expect(await answers.evaluate((n) => n.scrollHeight - n.clientHeight)).toBeLessThan(2);
        }
      });
    }

    test('folded, the dock is one line and the last message is clear of it', async ({ page }) => {
      await seed(page, [LONGEST]);
      await toBottom(page);
      const fold = (await page.getByTestId('decision-fold').boundingBox())!;
      expect(fold.height).toBeLessThanOrEqual(48);
      const last = (await page.getByTestId('msg').last().boundingBox())!;
      expect(last.y + last.height).toBeLessThanOrEqual(fold.y);
    });

    test('open, the last message is clear of the dock, and new messages keep following', async ({
      page,
    }) => {
      await seed(page, [LONGEST]);
      await open(page);
      await toBottom(page);
      const clear = async (): Promise<void> => {
        const d = (await dock(page).boundingBox())!;
        const last = (await page.getByTestId('msg').last().boundingBox())!;
        expect(last.y + last.height).toBeLessThanOrEqual(d.y);
      };
      await clear();
      await page.evaluate(() => {
        const w = window as unknown as {
          __store: { getState(): { applyEvent(e: unknown): void } };
        };
        w.__store.getState().applyEvent({
          type: 'chat.message',
          chatId: 'chat_needs',
          seq: 999,
          ts: Date.now(),
          messageId: 'm-new',
          role: 'assistant',
          content: 'A new message that arrives while the dock is open.',
        });
      });
      await expect(page.getByText('A new message that arrives')).toBeVisible();
      await expect.poll(() => atBottom(stream(page))).toBe(true);
      await clear();
    });

    test('the skill list opens over the dock, folded and open', async ({ page }) => {
      await page.route('**/api/skills*', (r) =>
        r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ skills: ['plant', 'plan-travel', 'deploy', 'buy', 'sync'] }),
        }),
      );
      await seed(page, [SHORT]);
      for (const opened of [false, true]) {
        if (opened) await open(page);
        await page.getByTestId('composer-input').fill('/');
        const menu = page.getByTestId('composer-skill-menu');
        await expect(menu).toBeVisible();
        const m = (await menu.boundingBox())!;
        const d = (await dock(page).boundingBox())!;
        const y = (Math.max(m.y, d.y) + Math.min(m.y + m.height, d.y + d.height)) / 2;
        expect(y).toBeGreaterThan(m.y);
        expect(y).toBeLessThan(m.y + m.height);
        const onTop = await menu.evaluate(
          (n, at) => n.contains(document.elementFromPoint(at.x, at.y)),
          { x: m.x + m.width / 2, y },
        );
        expect(onTop).toBe(true);
        await page.getByTestId('composer-input').fill('');
      }
    });

    test('the wheel over a card whose text fits scrolls the chat', async ({ page }) => {
      await seed(page, [SHORT]);
      await open(page);
      await toBottom(page);
      const before = await top(stream(page));
      const box = (await page.getByTestId('decision-card').boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + 30);
      await page.mouse.wheel(0, -300);
      await expect.poll(() => top(stream(page))).toBeLessThan(before);
    });

    test('over a card that overflows, the wheel scrolls its text and then the chat', async ({
      page,
    }) => {
      await seed(page, [LONGEST]);
      await open(page);
      await toBottom(page);
      const body = page.locator('.dc-body');
      const overflows = await body.evaluate((n) => n.scrollHeight > n.clientHeight + 1);
      test.skip(!overflows, 'the card fits at this size');
      // The chat sits mid-way, so it can move either way.
      await stream(page).evaluate((n) => (n.scrollTop = (n.scrollHeight - n.clientHeight) / 2));
      const box = (await body.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      const chatBefore = await top(stream(page));
      await page.mouse.wheel(0, 60);
      await expect.poll(() => top(body)).toBeGreaterThan(0);
      expect(await top(stream(page))).toBe(chatBefore);
      for (let i = 0; i < 60 && !(await atBottom(body)); i++) await page.mouse.wheel(0, 300);
      await expect.poll(() => atBottom(body)).toBe(true);
      // A wheel gesture stays with the box it started in; a fresh one past the end goes to the chat.
      await page.waitForTimeout(800);
      await page.mouse.wheel(0, 300);
      await expect.poll(() => top(stream(page))).toBeGreaterThan(chatBefore);
    });
  });
}

test.describe('the dock covers the foot of the stream', () => {
  test.use({ viewport: { width: 1280, height: 560 } });

  test('find-in-chat lands above the dock, folded and open', async ({ page }) => {
    await seed(page, [LONGEST]);
    for (const opened of [false, true]) {
      if (opened) await open(page);
      await page.keyboard.press('Control+f');
      const find = page.getByRole('textbox').last();
      await find.fill(opened ? 'Message 10.' : 'Message 11.');
      await page.keyboard.press('Enter');
      const hit = page.getByText(opened ? 'Message 10.' : 'Message 11.').first();
      await expect(hit).toBeVisible();
      await expect
        .poll(async () => {
          const d = (await dock(page).boundingBox())!;
          const h = (await hit.boundingBox())!;
          return h.y + h.height <= d.y;
        })
        .toBe(true);
      await page.keyboard.press('Escape');
    }
  });

  test('jumping to a message lands above the dock', async ({ page }) => {
    await seed(page, [LONGEST]);
    await open(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        __layoutStore: { getState(): { place(ref: unknown, intent: string, seq?: number): void } };
      };
      w.__layoutStore.getState().place({ kind: 'chat', chatId: 'chat_needs' }, 'open', 36);
    });
    const hit = page.getByText('Message 36.').first();
    await expect(hit).toBeVisible();
    await expect
      .poll(async () => {
        const d = (await dock(page).boundingBox())!;
        const h = (await hit.boundingBox())!;
        return h.y + h.height <= d.y;
      })
      .toBe(true);
  });

  test('the scroll-to-bottom button sits above the dock, and leaves the card to it', async ({
    page,
  }) => {
    await seed(page, [SHORT]);
    await stream(page).evaluate((n) => (n.scrollTop = 0));
    const button = page.getByTestId('scroll-to-bottom');
    for (const opened of [false, true]) {
      if (opened) await open(page);
      await expect(button).toBeVisible();
      await expect(button).not.toContainText('Needs your answer');
      const d = (await dock(page).boundingBox())!;
      const b = (await button.boundingBox())!;
      expect(b.y + b.height).toBeLessThanOrEqual(d.y);
    }
  });
});

test('the scroll button keeps what is waiting on one line, however long', async ({ page }) => {
  await seedChats(page, [{ id: CHAT, cards: [SHORT] }]);
  await page.evaluate((chatId) => {
    const w = window as unknown as {
      __store: {
        getState(): { hydrate(rows: unknown[]): void; chats: Record<string, object> };
      };
    };
    const row = w.__store.getState().chats[chatId]!;
    w.__store.getState().hydrate([
      {
        ...row,
        decisions: [],
        chatStatus: {
          state: 'waiting_for_user',
          since: 0,
          waitingOn: 'handoff',
          message:
            'Plug the drive into the Mac under the desk, then unlock it with the key in the drawer',
        },
      },
    ]);
  }, CHAT);
  await stream(page).evaluate((n) => (n.scrollTop = 0));
  const button = page.getByTestId('scroll-to-bottom');
  const words = page.getByTestId('scroll-down-request');
  await expect(words).toContainText('Needs you');
  const b = (await button.boundingBox())!;
  const t = (await words.boundingBox())!;
  expect(t.y).toBeGreaterThanOrEqual(b.y);
  expect(t.y + t.height).toBeLessThanOrEqual(b.y + b.height);
  expect(t.x + t.width).toBeLessThanOrEqual(b.x + b.width);
});

test.describe('two panes', () => {
  test.use({ viewport: { width: 1600, height: 800 } });

  test('each dock keeps to half of its own pane', async ({ page }) => {
    await seedChats(page, [
      { id: 'chat_a', cards: [LONGEST] },
      { id: 'chat_b', cards: [MANY] },
    ]);
    await page.evaluate(() => {
      const w = window as unknown as {
        __layoutStore: { getState(): { place(ref: unknown, intent: string): void } };
      };
      w.__layoutStore.getState().place({ kind: 'chat', chatId: 'chat_b' }, 'beside');
    });
    await expect(page.getByTestId('decision-fold')).toHaveCount(2);
    await page.getByTestId('decision-fold').first().click();
    await page.getByTestId('decision-fold').first().click();
    await expect(page.getByTestId('decision-card')).toHaveCount(2);
    const rooms = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('[data-testid="decision-card"]')].map((card) => {
        const pane = card.closest<HTMLElement>('.chat-stream')!;
        return { card: card.getBoundingClientRect().height, room: pane.clientHeight };
      }),
    );
    expect(rooms).toHaveLength(2);
    for (const r of rooms) expect(r.card).toBeLessThanOrEqual(r.room / 2 + 1);
  });
});
