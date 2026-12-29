import { test, expect } from '@playwright/test';

test('⋯ → Copy link puts the chat’s address on the clipboard and says so', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/app/dev-harness.html?chat=chat_md');
  await page.getByTestId('action-more').click();
  await page.getByTestId('head-menu-copy-link').click();
  await expect(page.getByText('Copied', { exact: true })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toBe(`${new URL(page.url()).origin}/app/chats/chat_md`);
});
