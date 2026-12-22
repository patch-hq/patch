import { test, expect } from '@playwright/test';

// The new-chat screen is drawn once. Pinning the draft it resolved into the tab's ref, and making that
// draft, both happen as it opens; neither may rebuild the screen after it first painted, or a pick
// made in that moment (a host, a project, a typed word) is thrown away — which on a slow machine is
// where the specs that act at once on this screen lost their element.
test('the new-chat screen is mounted once and leaves one draft', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __mounts: number };
    w.__mounts = 0;
    new MutationObserver((muts) => {
      for (const m of muts)
        for (const n of Array.from(m.addedNodes))
          if (
            n instanceof HTMLElement &&
            (n.matches('[data-testid="new-chat-main"]') ||
              n.querySelector('[data-testid="new-chat-main"]'))
          )
            w.__mounts += 1;
    }).observe(document, { childList: true, subtree: true });
  });
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && /while rendering a different component/.test(m.text()))
      errors.push(m.text());
  });
  await page.goto('/app/dev-harness.html?chat=new&hosts=two');
  await expect(page.getByTestId('host-option-d1')).toBeVisible();
  // The tab's ref has been pinned to its draft by now.
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('patch.newChatDrafts.v1')))
    .not.toBeNull();
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as unknown as { __mounts: number }).__mounts)).toBe(1);
  const drafts = await page.evaluate(
    () =>
      Object.keys(
        JSON.parse(localStorage.getItem('patch.newChatDrafts.v1') ?? '{"drafts":{}}').drafts,
      ).length,
  );
  expect(drafts).toBe(1);
  expect(errors).toEqual([]);
});
