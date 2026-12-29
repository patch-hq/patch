import { test, expect } from '@playwright/test';

// spec/14 § Status badges — a chat whose goal is waiting draws its own glyph, not the working dot.
test('a waiting chat has a symbol no other state uses', async ({ page }) => {
  await page.goto('/app/dev-harness.html');
  const waiting = page.getByTestId('chat-row-chat_goal_ember_waiting').getByTestId('badge-waiting');
  await expect(waiting).toBeVisible();
  await expect(waiting).toHaveAttribute('title', 'Waiting');
  await expect(waiting).toHaveCSS('animation-name', 'none');

  const working = page.getByTestId('chat-row-chat_goal_ember').getByTestId('badge-working');
  await expect(working).toBeVisible();

  const glyph = await waiting.locator('svg').innerHTML();
  for (const other of ['badge-agents', 'badge-background', 'badge-monitoring']) {
    expect(await page.getByTestId(other).first().locator('svg').innerHTML()).not.toEqual(glyph);
  }
});
