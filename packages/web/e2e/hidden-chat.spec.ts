import { test, expect } from '@playwright/test';
import { serverAppliesPersonChanges } from './support/personChanges.js';

// spec/04 § Hidden, spec/14 § Sidebar item 6: a hidden chat is running but out
// of the active list. Its own panel carries a Hidden banner whose Show POSTs
// `/hide { hidden: false }`. The Hidden view is in `lifecycle-views.spec.ts`.
//
// Real browser against the dev harness, which seeds `chat_hidden` (active,
// hidden). The server is stubbed with `page.route`.

const COUNTS = { hidden: 2, archived: 1, snoozed: 0, deleted: 0, automations: 0 };

function hiddenFixture(chatId: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    chatId,
    name,
    preview: null,
    folder: '/home/tom/projects/portfolio',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    snoozedUntil: null,
    hidden: true,
    lastUpdated: 100,
    lastActivityAt: 100,
    hostId: 'd1',
    permissionMode: 'auto',
    jobId: null,
    statusSummary: null,
    statusKind: null,
    ...extra,
  };
}

const HIDDEN_LIST = [
  hiddenFixture('chat_hidden', 'inbox triage run'),
  hiddenFixture('hid_run', 'photo triage run', {
    chatStatus: { state: 'running', since: 0 },
    jobId: 'job_1',
    lastUpdated: 200,
    lastActivityAt: 200,
  }),
];

type Page = import('@playwright/test').Page;

async function stubServer(page: Page): Promise<Array<{ chatId: string; body: unknown }>> {
  await page.route('**/api/chats/counts', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(COUNTS),
    }),
  );
  await page.route('**/api/chats?hidden=only*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ chats: HIDDEN_LIST }),
    }),
  );
  await serverAppliesPersonChanges(page);
  const posts: Array<{ chatId: string; body: unknown }> = [];
  await page.route('**/api/chats/*/hide', (route) => {
    const m = /\/api\/chats\/([^/]+)\/hide$/.exec(new URL(route.request().url()).pathname);
    posts.push({ chatId: m?.[1] ?? '', body: route.request().postDataJSON() });
    return route.fallback();
  });
  return posts;
}

test.describe('Hidden chat panel', () => {
  test('shows a Hidden banner whose Show un-hides without sending', async ({ page }) => {
    const posts = await stubServer(page);
    await page.goto('/app/dev-harness.html?chat=chat_hidden');
    const banner = page.getByTestId('hidden-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Hidden');
    // Hidden is a state of running: the chat still takes messages.
    await expect(page.getByTestId('composer')).toBeVisible();

    await page.getByTestId('show-banner-btn').click();
    await expect.poll(() => posts).toEqual([{ chatId: 'chat_hidden', body: { hidden: false } }]);
    await expect(banner).toHaveCount(0);
    await expect(page.locator('.sb-scroll [data-testid="chat-row-chat_hidden"]')).toBeVisible();
  });

  test('an active, shown chat has no Hidden banner', async ({ page }) => {
    await stubServer(page);
    await page.goto('/app/dev-harness.html?chat=chat_md');
    await expect(page.getByTestId('chat-main')).toBeVisible();
    await expect(page.getByTestId('hidden-banner')).toHaveCount(0);
  });
});
