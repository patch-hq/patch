import { test, expect, type Page } from '@playwright/test';

// Decision cards in a real browser (spec/14 § Decision cards). `chat_decisions` in dev-harness.tsx holds one card of
// every kind. jsdom covers the actions; this proves the dock under real CSS, that an answer is an ordinary message
// naming its card, and that the keys and the composer share one text field. The dock's room is in
// decision-dock-layout.spec.ts.
const HARNESS = '/app/dev-harness.html?chat=chat_decisions&ws=fake';

// A 2×2 PNG for the card's thumbnail (the harness has no server to publish artifacts).
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP8z8DwnwEJMDEgAVQJAPTgB/2y0jznAAAAAElFTkSuQmCC',
  'base64',
);

async function stub(page: Page): Promise<{ settled: unknown[] }> {
  const settled: unknown[] = [];
  await page.route('**/api/chats/chat_decisions/artifact/**', (r) =>
    r.fulfill({ status: 200, contentType: 'image/png', body: PNG }),
  );
  await page.route('**/api/chats/*/decisions/*', (r) => {
    settled.push({ url: r.request().url(), body: r.request().postDataJSON() });
    return r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  });
  await page.route('**/api/hooks/check', (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ decision: 'allow', results: [] }),
    }),
  );
  return { settled };
}

/** What `chat.state` does on arrival: the deck learns the cards. */
async function load(page: Page): Promise<void> {
  await page.goto(HARNESS);
  await page.waitForFunction(() => '__deckStore' in window && '__outbox' in window);
  await page.evaluate(() => {
    const w = window as unknown as {
      __store: { getState(): { chats: Record<string, { decisions?: unknown[] }> } };
      __deckStore: { getState(): { received(c: string, s: unknown[], w: boolean): void } };
    };
    const cards = w.__store.getState().chats['chat_decisions']!.decisions!;
    w.__deckStore.getState().received('chat_decisions', cards, false);
  });
  await expect(page.getByTestId('decision-fold')).toBeVisible();
}

const sent = (page: Page): Promise<{ text: string; answers?: unknown }[]> =>
  page.evaluate(() =>
    (
      window as unknown as {
        __outbox: { turns(): { text: string; answers?: unknown }[] };
      }
    ).__outbox
      .turns()
      .map((t) => ({ text: t.text, ...(t.answers ? { answers: t.answers } : {}) })),
  );

async function open(page: Page): Promise<void> {
  await page.getByTestId('decision-fold').click();
  await expect(page.getByTestId('decision-card')).toBeVisible();
}

/** Jump to the n-th card (0-based) from the position menu. */
async function goTo(page: Page, n: number): Promise<void> {
  await page.getByTestId('decision-position').click();
  await page.getByTestId('decision-jump-option').nth(n).click();
}
test.describe('decision cards', () => {
  test('arrive folded, name the question and the count, and never take the cursor', async ({
    page,
  }) => {
    await stub(page);
    await load(page);
    await expect(page.getByTestId('decision-card')).toHaveCount(0);
    const line = page.getByTestId('decision-fold');
    await expect(line).toContainText('Send the order email to the shop?');
    await expect(line).toHaveAccessibleName('Send the order email to the shop?, 5 waiting for you');
    const inDock = await page.evaluate(
      () => document.activeElement?.closest('[data-testid="decision-dock"]') !== null,
    );
    expect(inDock).toBe(false);
    await expect(page.getByTestId('composer-input')).toHaveAttribute(
      'placeholder',
      'Type a message',
    );
  });

  test('the position opens a list of every card and jumps to the one picked', async ({ page }) => {
    await stub(page);
    await load(page);
    await open(page);
    await page.getByTestId('decision-position').click();
    const options = page.getByTestId('decision-jump-option');
    await expect(options).toHaveCount(5);
    await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true');
    await expect(options.nth(3)).toContainText('What budget for Rob?');
    await options.nth(3).click();
    await expect(page.getByTestId('decision-jump')).toHaveCount(0);
    await expect(page.getByTestId('decision-title')).toHaveText('What budget for Rob?');
    await expect(page.getByTestId('decision-position')).toContainText('4 of 5');
  });

  test('open, the card sits above the composer with every slot laid out', async ({ page }) => {
    await stub(page);
    await load(page);
    await open(page);
    await expect(page.getByTestId('decision-position')).toHaveText('1 of 5');
    await expect(page.getByTestId('decision-title')).toHaveText(
      'Send the order email to the shop?',
    );
    await expect(page.getByTestId('decision-draft')).toContainText('Please hold one stock pot');
    await expect(page.getByTestId('decision-ref')).toHaveCount(2);
    await expect(page.getByTestId('composer-input')).toHaveAttribute(
      'placeholder',
      'Type another answer',
    );
    const card = (await page.getByTestId('decision-card').boundingBox())!;
    const composer = (await page.getByTestId('composer-input').boundingBox())!;
    expect(card.y + card.height).toBeLessThanOrEqual(composer.y + 1);
    // There is no note field of its own: the composer is the one place to type.
    await expect(page.getByTestId('decision-note')).toHaveCount(0);
    const thumb = (await page.getByTestId('decision-image').boundingBox())!;
    expect(thumb.height).toBeGreaterThanOrEqual(80);
  });

  test('a thumbnail opens full screen and Esc closes it, leaving the card open', async ({
    page,
  }) => {
    await stub(page);
    await load(page);
    await open(page);
    await page.getByTestId('decision-image').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('decision-card')).toBeVisible();
  });

  test('words in the composer go with the button: an answer is a message naming its card', async ({
    page,
  }) => {
    await stub(page);
    await load(page);
    await open(page);
    await page.getByTestId('composer-input').fill('ask for Friday');
    await page.getByTestId('decision-yes').click();
    await expect(page.getByTestId('decision-title')).toHaveText('Which colour?');
    await expect(page.getByTestId('decision-position')).toHaveText('1 of 4');
    expect(await sent(page)).toEqual([
      {
        text: 'ask for Friday',
        answers: { decisionId: 'd-yesno', picks: ['Yes'] },
      },
    ]);
    await expect(page.getByTestId('composer-input')).toHaveValue('');
  });

  test('Send answers with the words alone, and is off with nothing typed', async ({ page }) => {
    await stub(page);
    await load(page);
    await open(page);
    await expect(page.getByTestId('send-btn')).toBeDisabled();
    await page.getByTestId('composer-input').fill('neither, something warmer');
    await page.keyboard.press('Enter');
    expect(await sent(page)).toEqual([
      { text: 'neither, something warmer', answers: { decisionId: 'd-yesno' } },
    ]);
  });

  test('a text card takes the typed answer, and Nothing to add settles on its own', async ({
    page,
  }) => {
    const { settled } = await stub(page);
    await load(page);
    await open(page);
    await goTo(page, 3);
    await expect(page.getByTestId('composer-input')).toHaveAttribute(
      'placeholder',
      'Type an answer',
    );
    await page.getByTestId('composer-input').fill('around £50');
    await expect(page.getByTestId('decision-nothing')).toBeDisabled();
    await page.getByTestId('send-btn').click();
    expect(await sent(page)).toEqual([{ text: 'around £50', answers: { decisionId: 'd-text' } }]);
    // The next card is the answer card, which stays; nothing else was settled by request.
    expect(settled).toEqual([]);
  });

  test('multi rows tick and Send answers with the picks', async ({ page }) => {
    await stub(page);
    await load(page);
    await open(page);
    await goTo(page, 2);
    await expect(page.getByRole('checkbox')).toHaveCount(3);
    await expect(page.getByTestId('decision-send')).toBeDisabled();
    await page.getByRole('checkbox').nth(0).click();
    await page.getByRole('checkbox').nth(2).click();
    await page.getByTestId('decision-send').click();
    expect(await sent(page)).toEqual([
      { text: '', answers: { decisionId: 'd-multi', picks: ['John Lewis', 'Amazon'] } },
    ]);
  });

  test('Dismiss, from the menu, settles only that card and sends no message', async ({ page }) => {
    const { settled } = await stub(page);
    await load(page);
    await open(page);
    await page.getByTestId('decision-more').click();
    await page.getByText(/^Dismiss \(/).click();
    await expect.poll(() => settled.length).toBe(1);
    expect(settled[0]).toMatchObject({
      url: expect.stringContaining('/api/chats/chat_decisions/decisions/d-yesno'),
      body: { action: 'dismiss' },
    });
    expect(await sent(page)).toEqual([]);
  });

  test('Dismiss all, from the menu, asks first and then settles every card', async ({ page }) => {
    const { settled } = await stub(page);
    await load(page);
    await open(page);
    await page.getByTestId('decision-more').click();
    await page.getByText('Dismiss all', { exact: true }).click();
    await expect(page.getByTestId('confirm-modal')).toContainText('Dismiss all 5?');
    await page.getByTestId('confirm-cancel').click();
    expect(settled).toHaveLength(0);
    await page.getByTestId('decision-more').click();
    await page.getByText('Dismiss all', { exact: true }).click();
    await page.getByTestId('confirm-ok').click();
    await expect.poll(() => settled.length).toBe(5);
    for (const s of settled) expect(s).toMatchObject({ body: { action: 'dismiss' } });
    expect(await sent(page)).toEqual([]);
  });

  test('fits a phone-width window', async ({ page }) => {
    await stub(page);
    await page.setViewportSize({ width: 390, height: 800 });
    await load(page);
    await open(page);
    const card = (await page.getByTestId('decision-card').boundingBox())!;
    expect(card.x).toBeGreaterThanOrEqual(0);
    expect(card.x + card.width).toBeLessThanOrEqual(390);
  });

  test('the keys: ⇧→ steps, a number answers, Esc folds, a held key answers once', async ({
    page,
  }) => {
    await stub(page);
    await load(page);
    await page.getByTestId('decision-fold').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('decision-card')).toBeFocused();
    await page.keyboard.press('Shift+ArrowRight');
    await expect(page.getByTestId('decision-title')).toHaveText('Which colour?');
    await page.keyboard.down('2');
    await page.keyboard.down('2');
    await page.keyboard.down('2');
    await page.keyboard.up('2');
    await expect(page.getByTestId('decision-title')).toHaveText('Which stores should I check?');
    expect((await sent(page)).length).toBe(1);
    expect(await sent(page)).toMatchObject([
      { answers: { decisionId: 'd-choice', picks: ['Blue'] } },
    ]);
    await page.getByTestId('decision-card').focus();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('decision-card')).toHaveCount(0);
    await expect(page.getByTestId('decision-fold')).toBeVisible();
  });

  test('a new answer takes the place of one that did not go', async ({ page }) => {
    await stub(page);
    await load(page);
    await open(page);
    await page.getByTestId('decision-yes').click();
    await expect.poll(async () => (await sent(page)).length).toBe(1);
    await page.evaluate(() => {
      const { __outbox } = window as unknown as {
        __outbox: {
          turns(): { chatId: string; localId: string }[];
          refuse(chatId: string, localId: string, message: string): boolean;
        };
      };
      const [turn] = __outbox.turns();
      __outbox.refuse(turn!.chatId, turn!.localId, 'Not uploaded');
    });
    await page.keyboard.press('Shift+ArrowLeft');
    await expect(page.getByTestId('decision-title')).toHaveText(
      'Send the order email to the shop?',
    );
    await page.getByTestId('decision-no').click();
    await expect
      .poll(async () => (await sent(page)).map((t) => (t.answers as { picks: string[] }).picks))
      .toEqual([[expect.any(String)]]);
    expect(await sent(page)).toMatchObject([{ answers: { decisionId: 'd-yesno' } }]);
  });

  test('an answer a server is too old to take is kept as not sent, and the card is back', async ({
    page,
  }) => {
    await stub(page);
    await load(page);
    await open(page);
    await page.evaluate(() =>
      (
        window as unknown as { __presenceStore: { setState(s: object): void } }
      ).__presenceStore.setState({ serverProtocol: 28 }),
    );
    await page.getByTestId('composer-input').fill('carefully');
    await page.getByTestId('decision-yes').click();
    await expect(page.getByText('Not sent: Patch server needs updating')).toBeVisible();
    await expect(page.getByTestId('chat-stream')).toContainText('carefully');
    await expect(page.getByTestId('decision-position')).toContainText('of 5');
  });

  test('Esc in the composer does not fold the dock', async ({ page }) => {
    await stub(page);
    await load(page);
    await open(page);
    await page.getByTestId('composer-input').fill('half a thought');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('decision-card')).toBeVisible();
    await expect(page.getByTestId('composer-input')).toHaveValue('half a thought');
  });

  test('a card that goes while words are typed folds the dock and keeps the words', async ({
    page,
  }) => {
    await stub(page);
    await load(page);
    await open(page);
    await page.getByTestId('composer-input').fill('my answer to the first');
    // The agent withdraws every card while the words are still in the box.
    await page.evaluate(() => {
      const w = window as unknown as {
        __store: {
          getState(): {
            chats: Record<string, Record<string, unknown>>;
            hydrate(rows: unknown[]): void;
          };
        };
        __deckStore: { getState(): { received(c: string, s: unknown[], w: boolean): void } };
      };
      const row = w.__store.getState().chats['chat_decisions']!;
      const cards = row['decisions'] as { id: string }[];
      w.__store.getState().hydrate([{ ...row, decisions: cards.slice(1) }]);
      w.__deckStore.getState().received('chat_decisions', cards.slice(1), true);
    });
    await expect(page.getByTestId('decision-card')).toHaveCount(0);
    await expect(page.getByTestId('decision-fold')).toBeVisible();
    await expect(page.getByTestId('composer-input')).toHaveValue('my answer to the first');
    await expect(page.getByTestId('composer-input')).toHaveAttribute(
      'placeholder',
      'Type a message',
    );
  });
});
