import { test, expect } from '@playwright/test';

// spec/14 § Composer — unsent composer text is OWNED by the chat it was typed
// in: leave that chat and it goes with it, come back and it is exactly as you
// left it. Real browser + the real ChatRoute/Composer (dev harness, no
// backend), so this proves the DOM the user actually types into.
//
// ChatRoute.composerIsolation.test.tsx proves the other half — a chat's
// text is never shown in a DIFFERENT chat.
const HARNESS = '/app/dev-harness.html';

async function chatIds(page: import('@playwright/test').Page): Promise<string[]> {
  return page
    .locator('.sb-folder [data-testid^="chat-row-"]')
    .evaluateAll((els) =>
      els.map((el) => el.getAttribute('data-testid')!.replace('chat-row-', '')),
    );
}

test.describe('unsent composer text follows its chat', () => {
  test('type, switch chat, switch back — the text is still there', async ({ page }) => {
    await page.goto(HARNESS);
    const ids = await chatIds(page);
    expect(ids.length).toBeGreaterThan(1);
    const [first, second] = ids as [string, string];

    await page.goto(`${HARNESS}?chat=${first}`);
    const typed = 'half-written question for the first chat';
    await page.getByTestId('composer-input').fill(typed);

    await page.getByTestId(`chat-row-${second}`).click();
    await expect(page.getByTestId(`chat-row-${second}`)).toHaveClass(/active/);
    await expect(page.getByTestId('composer-input')).toHaveValue('');

    await page.getByTestId(`chat-row-${first}`).click();
    await expect(page.getByTestId(`chat-row-${first}`)).toHaveClass(/active/);
    await expect(page.getByTestId('composer-input')).toHaveValue(typed);
  });

  test('two chats each keep their own text', async ({ page }) => {
    await page.goto(HARNESS);
    const ids = await chatIds(page);
    const [first, second] = ids as [string, string];

    await page.goto(`${HARNESS}?chat=${first}`);
    await expect(page.getByTestId(`chat-row-${first}`)).toHaveClass(/active/);
    await page.getByTestId('composer-input').fill('text belonging to the first chat');

    await page.getByTestId(`chat-row-${second}`).click();
    // Wait for the switch to land: filling before it does types into the chat
    // you are LEAVING, which is a test bug that reads like a leak.
    await expect(page.getByTestId(`chat-row-${second}`)).toHaveClass(/active/);
    await expect(page.getByTestId('composer-input')).toHaveValue('');
    await page.getByTestId('composer-input').fill('text belonging to the second chat');

    await page.getByTestId(`chat-row-${first}`).click();
    await expect(page.getByTestId(`chat-row-${first}`)).toHaveClass(/active/);
    await expect(page.getByTestId('composer-input')).toHaveValue(
      'text belonging to the first chat',
    );
    await page.getByTestId(`chat-row-${second}`).click();
    await expect(page.getByTestId(`chat-row-${second}`)).toHaveClass(/active/);
    await expect(page.getByTestId('composer-input')).toHaveValue(
      'text belonging to the second chat',
    );
  });

  test('the text survives a reload of the same chat', async ({ page }) => {
    // Per-test context isolation already gives this spec an empty localStorage,
    // so nothing clears it here — an addInitScript clear would re-run on the
    // reload and undo the very thing under test.
    await page.goto(HARNESS);
    const [first] = (await chatIds(page)) as [string];

    await page.goto(`${HARNESS}?chat=${first}`);
    await expect(page.getByTestId(`chat-row-${first}`)).toHaveClass(/active/);
    await page.getByTestId('composer-input').fill('survives a reload');

    await page.reload();
    await expect(page.getByTestId('composer-input')).toHaveValue('survives a reload');
  });
});

// spec/14 § Composer — server-owned drafts: a surface whose composer has
// focus is never overwritten under the cursor by an incoming
// `composer_draft.updated`/`.cleared`; it takes the newer text only once the
// composer loses focus. The harness has no live socket, so
// `window.__composerDraftStore` (dev-harness.tsx) simulates the frame the way
// the real WS hub would broadcast it.
declare global {
  interface Window {
    __composerDraftStore?: {
      getState(): {
        applyDraftUpdated(
          chatId: string,
          text: string,
          updatedAt: number,
          from?: string,
          instead?: boolean,
        ): void;
        applyDraftCleared(
          chatId: string,
          updatedAt: number,
          from?: string,
          instead?: boolean,
        ): void;
      };
    };
  }
}

test.describe('a focused composer is never clobbered under the cursor', () => {
  test('an incoming update is held while typing, then applied on blur', async ({ page }) => {
    await page.goto(HARNESS);
    const [chatId] = (await chatIds(page)) as [string];
    await page.goto(`${HARNESS}?chat=${chatId}`);

    const composer = page.getByTestId('composer-input');
    await composer.fill('still typing this');
    await expect(composer).toBeFocused();
    // The edit has been sent (debounced), so the update is the server's answer to it, not an edit still owed.
    await page.waitForTimeout(800);

    // A newer draft arrives from another surface while this one is focused.
    await page.evaluate(
      ([id, text]) => {
        window
          .__composerDraftStore!.getState()
          .applyDraftUpdated(id, text, Date.now() + 60_000, undefined, true);
      },
      [chatId, 'typed on the other surface'] as const,
    );

    // Still showing what was typed here — the incoming update must not have
    // touched the DOM while focused.
    await expect(composer).toHaveValue('still typing this');

    // Losing focus resolves it: the newer text takes over.
    await composer.evaluate((el) => (el as HTMLTextAreaElement).blur());
    await expect(composer).toHaveValue('typed on the other surface');
  });

  test('a clear held while focused empties the composer on blur', async ({ page }) => {
    await page.goto(HARNESS);
    const [chatId] = (await chatIds(page)) as [string];
    await page.goto(`${HARNESS}?chat=${chatId}`);

    const composer = page.getByTestId('composer-input');
    await composer.fill('about to be cleared elsewhere');
    await expect(composer).toBeFocused();
    // The edit has been sent (debounced), so the update is the server's answer to it, not an edit still owed.
    await page.waitForTimeout(800);

    await page.evaluate(
      ([id]) => {
        window
          .__composerDraftStore!.getState()
          .applyDraftCleared(id, Date.now() + 60_000, undefined, true);
      },
      [chatId] as const,
    );
    await expect(composer).toHaveValue('about to be cleared elsewhere');

    await composer.evaluate((el) => (el as HTMLTextAreaElement).blur());
    await expect(composer).toHaveValue('');
  });

  test('reopening the chat (remount) shows the newer text without needing a blur', async ({
    page,
  }) => {
    await page.goto(HARNESS);
    const ids = await chatIds(page);
    const [first, second] = ids as [string, string];
    await page.goto(`${HARNESS}?chat=${first}`);

    const composer = page.getByTestId('composer-input');
    await composer.fill('typing in the first chat');
    // The edit has been sent (debounced), so the update is the server's answer to it, not an edit still owed.
    await page.waitForTimeout(800);

    await page.evaluate(
      ([id, text]) => {
        window
          .__composerDraftStore!.getState()
          .applyDraftUpdated(id, text, Date.now() + 60_000, undefined, true);
      },
      [first, 'newer text while away'] as const,
    );

    // Navigate away (unfocuses AND unmounts this chat's composer) and back —
    // the remount reads the store fresh, same as any other reopen.
    await page.getByTestId(`chat-row-${second}`).click();
    await expect(page.getByTestId(`chat-row-${second}`)).toHaveClass(/active/);
    await page.getByTestId(`chat-row-${first}`).click();
    await expect(page.getByTestId(`chat-row-${first}`)).toHaveClass(/active/);
    await expect(composer).toHaveValue('newer text while away');
  });
});
