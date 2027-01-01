import { test, expect, type Page } from '@playwright/test';

// Real-browser e2e (dev harness, real ChatRoute + real CSS, no backend) for
// spec/14 § Manager view: the Manager is an ordinary chat with one extra
// header action, and finished chats reach it as collapsed notes.
const MANAGER = '/app/dev-harness.html?chat=thread_manager';
const REGULAR = '/app/dev-harness.html?chat=chat_bus';

async function emit(page: Page, event: unknown): Promise<void> {
  await page.evaluate((ev) => {
    (window as unknown as { __store: { getState(): { applyEvent(e: unknown): void } } }).__store
      .getState()
      .applyEvent(ev);
  }, event);
}

test.describe('Manager view', () => {
  test('is the conversation alone: no Threads strip', async ({ page }) => {
    await page.goto(MANAGER);
    await expect(page.getByTestId('chat-stream')).toBeVisible();
    await expect(page.getByTestId('threads-strip')).toHaveCount(0);
    await expect(page.locator('.threads-divider')).toHaveCount(0);
    // The Notify / Auto-notify reach switch is the Manager's one header control
    // besides the gear: shown here, and on no ordinary chat (below).
    await expect(page.getByTestId('reach-switch')).toBeVisible();
  });

  test('keeps the Notify / Auto-notify reach switch in its header', async ({ page }) => {
    await page.goto(MANAGER);
    await expect(page.getByTestId('reach-switch')).toBeVisible();
    await expect(page.getByTestId('reach-switch')).toHaveText(/Notify/);
  });

  test('has a Manager settings gear in the chat bar that opens Settings → Manager', async ({
    page,
  }) => {
    await page.goto(MANAGER);
    const gear = page.getByTestId('action-manager-settings');
    await expect(gear).toBeVisible();
    await expect(gear).toHaveAttribute('aria-label', 'Manager settings');
    await gear.click();
    await expect(page.getByTestId('settings-manager')).toBeVisible();
  });

  test('an ordinary chat has no Manager settings gear', async ({ page }) => {
    await page.goto(REGULAR);
    await expect(page.getByTestId('chat-head')).toBeVisible();
    await expect(page.getByTestId('action-manager-settings')).toHaveCount(0);
    await expect(page.getByTestId('reach-switch')).toHaveCount(0);
  });

  test('finished chats arrive as one collapsed "Automatic" row listing each chat', async ({
    page,
  }) => {
    await page.goto(MANAGER);
    await expect(page.getByTestId('chat-stream')).toBeVisible();
    const base = 9000;
    for (const [i, name] of ['Bus tracker', 'Garden podcast'].entries()) {
      await emit(page, {
        type: 'chat.note',
        chatId: 'thread_manager',
        label: `Finished · ${name}`,
        text: `Chat: c${i}\nLink: patch://chats/c${i}\n\nLast reply:\nShould I carry on?`,
        seq: base + i,
        createdAt: Date.now(),
      });
    }
    await emit(page, {
      type: 'chat.message',
      chatId: 'thread_manager',
      role: 'user',
      origin: 'machine',
      content: '2 chats finished in the last 30 min.',
      line: {
        type: 'trigger',
        source: 'finished_chats',
        detail: '2 chats finished in the last 30 min.',
        body: '2 chats finished in the last 30 min.',
      },
      seq: base + 2,
      createdAt: Date.now(),
    });
    // One collapsed "Automatic · Chats finished" row holding every chat, not a line per chat.
    const row = page.getByTestId('inbound-row');
    await expect(row).toHaveCount(1);
    await expect(page.locator('[data-line-type="note"]')).toHaveCount(0);
    await expect(row.getByTestId('inbound-chip')).toHaveText('Automatic');
    await expect(row.getByTestId('inbound-name')).toHaveText('Chats finished');
    await expect(row).toContainText('Bus tracker and Garden podcast');
    const toggle = row.getByTestId('inbound-toggle');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByText('Should I carry on?')).toHaveCount(0);
    await toggle.click();
    await expect(row.getByTestId('inbound-item')).toHaveCount(2);
    await expect(page.getByText('Should I carry on?').first()).toBeVisible();
    await expect(row.getByTestId('inbound-body')).toContainText(
      '2 chats finished in the last 30 min.',
    );
    // Not drawn as the user typing.
    await expect(page.locator('.msg-user')).toHaveCount(0);
  });

  test('the sidebar Manager row carries a voice note and a call', async ({ page }) => {
    await page.goto(MANAGER);
    await expect(page.getByTestId('row-call')).toBeVisible();
    await expect(page.getByTestId('row-handsfree')).toHaveCount(0);
    await expect(page.getByTestId('batch-tab-manager')).toHaveCount(0);
  });
});
