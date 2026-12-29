import { test, expect, type Page } from '@playwright/test';

// A card that appears never takes the keyboard from the person typing (spec/14 § Main chat panel —
// Permission prompts): its number keys answer it only once it has been selected.

const CHAT = 'chat_replay_dupe';

async function apply(page: Page, events: Record<string, unknown>[]): Promise<void> {
  await page.evaluate((all) => {
    const { __store } = window as unknown as {
      __store: { getState(): { applyEvent(e: unknown): void } };
    };
    for (const e of all) __store.getState().applyEvent(e);
  }, events);
}

const request = (seq: number, tool: string, args: unknown): Record<string, unknown> => ({
  type: 'chat.permission_request',
  chatId: CHAT,
  requestId: `req-${seq}`,
  request: { tool, args },
  seq,
});

test('digits typed in the composer while cards appear answer none of them', async ({ page }) => {
  // A socket to answer on: without one no key could approve anything.
  await page.goto(`/app/dev-harness.html?chat=${CHAT}&ws=fake`);
  // Plan mode with two requests waiting offers every key there is, 1 to 5.
  await page.evaluate((chatId) => {
    const { __store } = window as unknown as {
      __store: {
        setState(f: (s: { chats: Record<string, object> }) => object): void;
      };
    };
    __store.setState((s) => ({
      chats: { ...s.chats, [chatId]: { ...s.chats[chatId], permissionMode: 'plan' } },
    }));
  }, CHAT);
  const composer = page.getByTestId('composer-input');
  await composer.click();
  await page.keyboard.type('port ');

  await apply(page, [
    request(0, 'Bash', { command: 'rm -rf build' }),
    request(1, 'Write', { file_path: '/tmp/a', content: 'a' }),
  ]);
  const cards = page.getByTestId('permission');
  await expect(cards).toHaveCount(2);
  await expect(cards.first().getByTestId('permission-approve-resume-bypass')).toBeVisible();
  await expect(cards.first().getByTestId('permission-approve-all')).toBeVisible();
  await page.keyboard.type('54321');

  await expect(composer).toHaveValue('port 54321');
  await expect(page.getByTestId('permission-outcome')).toHaveCount(0);
  await expect(page.getByTestId('permission-reason-form')).toHaveCount(0);

  await cards.first().getByTestId('permission-command').click();
  await page.keyboard.press('1');
  await expect(page.getByTestId('permission-outcome')).toHaveCount(1);
});
