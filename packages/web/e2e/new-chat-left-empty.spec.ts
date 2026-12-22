import { test, expect, type Page, type Request } from '@playwright/test';

// Todoist: "Patch new chat should only save if you type, empty chat
// nothing". A new chat's header action (Editor) creates the chat before
// anything is sent (spec/14 § Sidebar §8, create-then-act). Left without a
// message sent or typed, that chat is deleted rather than staying in the list
// as an empty "New chat" (spec/14 § New chat drafts).

const NEW = '/app/dev-harness.html?chat=new';
// The device chooses the new chat's id; the host just echoes it back.
let CREATED = '';

async function stubCreate(page: Page): Promise<Request[]> {
  const deletes: Request[] = [];
  CREATED = '';
  await page.route('**/api/chats', (r) => {
    if (r.request().method() !== 'POST') return r.fallback();
    const body = JSON.parse(r.request().postData() ?? '{}') as { localId: string };
    CREATED = body.localId;
    return r.fulfill({
      status: 202,
      contentType: 'application/json',
      body: JSON.stringify({
        chatId: CREATED,
        folder: '/home/tom/projects/portfolio',
        status: 'pending',
      }),
    });
  });
  await page.route(/\/api\/chats\/[^/]+$/, (r) => {
    if (r.request().method() !== 'DELETE') return r.fallback();
    deletes.push(r.request());
    return r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  });
  return deletes;
}

async function openEditorOnNewChat(page: Page): Promise<void> {
  await page.goto(NEW);
  await page.getByTestId('new-chat-action-editor').click();
  await expect(page.getByTestId('new-chat-main')).toHaveCount(0);
  await expect(page.getByTestId(`chat-row-${CREATED}`)).toBeVisible();
}

// The chat's group has no chat tab once Editor replaced it: the + menu's Chat
// item brings it back (a chat tab already open is focused, not duplicated).
async function openChatTab(page: Page): Promise<void> {
  await page.locator('.tab-plus').first().click();
  await page.locator('[data-testid$="-new-chat"]').click();
}

test.describe('a new chat left without typing leaves nothing behind', () => {
  test('opened via Editor and left with nothing typed, the chat is deleted', async ({ page }) => {
    const deletes = await stubCreate(page);
    await openEditorOnNewChat(page);

    await page.getByTestId('chat-row-chat_md').click();

    await expect(page.getByTestId(`chat-row-${CREATED}`)).toHaveCount(0);
    await expect.poll(() => deletes.length).toBe(1);
  });

  test('typed into and then left, the chat is kept with its words', async ({ page }) => {
    const deletes = await stubCreate(page);
    await openEditorOnNewChat(page);
    // Editor replaced the view with the chat's Files tab (spec/14 § Panes
    // and tabs) — reopen the chat itself before typing into its composer.
    await openChatTab(page);
    await page.getByTestId('composer-input').fill('look at the router');

    await page.getByTestId('chat-row-chat_md').click();
    await expect(page.getByTestId('chat-row-chat_md')).toHaveClass(/active/);

    await expect(page.getByTestId(`chat-row-${CREATED}`)).toBeVisible();
    expect(deletes).toHaveLength(0);
    await page.getByTestId(`chat-row-${CREATED}`).click();
    await expect(page.getByTestId('composer-input')).toHaveValue('look at the router');
  });

  test('text typed on the new-chat screen before Editor carries into the chat', async ({
    page,
  }) => {
    const deletes = await stubCreate(page);
    await page.goto(NEW);
    // Text typed while the page is still settling can be wiped by a re-render:
    // type until it has held for a moment, then press Editor.
    await expect(async () => {
      await page.getByTestId('composer-input').fill('start here');
      await page.waitForTimeout(500);
      await expect(page.getByTestId('composer-input')).toHaveValue('start here', { timeout: 1000 });
    }).toPass({ timeout: 20_000 });
    await page.getByTestId('new-chat-action-editor').click();
    await expect(page.getByTestId('new-chat-main')).toHaveCount(0);
    // Editor replaces the view with the new chat's Files tab (spec/14 §
    // Panes and tabs — a plain click replaces the active tab, same as a live
    // chat's own Editor button) — reopen the chat itself to see its composer
    // carry the draft.
    await expect(page.getByTestId(`chat-row-${CREATED}`)).toBeVisible();
    await openChatTab(page);
    await expect(page.getByTestId('composer-input')).toHaveValue('start here');

    await page.getByTestId('chat-row-chat_md').click();
    await expect(page.getByTestId(`chat-row-${CREATED}`)).toBeVisible();
    expect(deletes).toHaveLength(0);
  });
});
