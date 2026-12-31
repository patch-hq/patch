import { test, expect } from '@playwright/test';

// spec/14 § Message links: a link to a new chat fills the message box and sends nothing.
const TEXT = `Plan the shed & paint?\n\n${'50% of a long line + more. '.repeat(150)}\nLast line`;

test('a link with text opens a new chat with it typed in, unsent', async ({ page }) => {
  let spawned = false;
  await page.route('**/api/chats', (r) => {
    if (r.request().method() === 'POST') spawned = true;
    return r.fallback();
  });
  const route = `/new-chat?text=${encodeURIComponent(TEXT)}`;
  await page.goto(`/app/dev-harness.html?route=${encodeURIComponent(route)}`);
  const composer = page.getByTestId('composer-input');
  await expect(composer).toBeVisible();
  await expect(composer).toHaveValue(TEXT);
  expect(spawned).toBe(false);
});
