import { test, expect, type Page } from '@playwright/test';

// A form card in a real browser (spec/14 § Decision cards → Form). `chat_form` in dev-harness.tsx holds one card
// asking a question of every kind. This proves the answers go out together, as one message naming the card.
const HARNESS = '/app/dev-harness.html?chat=chat_form&ws=fake';

async function load(page: Page): Promise<void> {
  await page.route('**/api/hooks/check', (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ decision: 'allow', results: [] }),
    }),
  );
  await page.goto(HARNESS);
  await page.waitForFunction(() => '__deckStore' in window && '__outbox' in window);
  await page.evaluate(() => {
    const w = window as unknown as {
      __store: { getState(): { chats: Record<string, { decisions?: unknown[] }> } };
      __deckStore: { getState(): { received(c: string, s: unknown[], w: boolean): void } };
    };
    const cards = w.__store.getState().chats['chat_form']!.decisions!;
    w.__deckStore.getState().received('chat_form', cards, false);
  });
  await page.getByTestId('decision-fold').click();
  await expect(page.getByTestId('form-questions')).toBeVisible();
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

test.describe('form card', () => {
  test('sends every answer together', async ({ page }) => {
    await load(page);
    const questions = page.getByTestId('form-question');
    await expect(questions).toHaveCount(5);
    const send = page.getByTestId('decision-send');
    await expect(send).toHaveText('Send answers');
    await expect(send).toBeDisabled();

    await questions.nth(0).getByRole('radio', { name: 'Yes' }).click();
    await expect(questions.nth(0).getByRole('radio', { name: 'Yes' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await questions.nth(1).getByTestId('form-select').selectOption('1 to 4 weeks');
    await questions.nth(2).getByRole('checkbox', { name: 'Itchy eyes' }).click();
    await questions.nth(2).getByRole('checkbox', { name: 'Sneezing' }).click();
    await questions.nth(3).getByTestId('form-number').fill('6');
    await expect(send).toBeEnabled();

    await send.click();
    expect(await sent(page)).toEqual([
      {
        text: '',
        answers: {
          decisionId: 'd-form',
          form: [['Yes'], ['1 to 4 weeks'], ['Itchy eyes', 'Sneezing'], ['6'], []],
        },
      },
    ]);
  });

  test('sends with one question answered, and the record says which were not', async ({ page }) => {
    await load(page);
    const yes = page.getByTestId('form-question').nth(0).getByRole('radio', { name: 'Yes' });
    const send = page.getByTestId('decision-send');
    await yes.click();
    await expect(send).toBeEnabled();
    await yes.click();
    await expect(send).toBeDisabled();
    await yes.click();
    await send.click();
    expect(await sent(page)).toEqual([
      { text: '', answers: { decisionId: 'd-form', form: [['Yes'], [], [], [], []] } },
    ]);
    const answers = page.getByTestId('decision-record-form').getByRole('definition');
    await expect(answers).toHaveText(['Yes', ...Array<string>(4).fill('Not answered')]);
  });

  test('a picked single answer clears when pressed again', async ({ page }) => {
    await load(page);
    const yes = page.getByTestId('form-question').nth(0).getByRole('radio', { name: 'Yes' });
    await yes.click();
    await yes.click();
    await expect(yes).toHaveAttribute('aria-checked', 'false');
  });
});
