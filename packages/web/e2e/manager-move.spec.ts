import { test, expect } from '@playwright/test';
import { addSecondHost, settingsUrl, stubSettingsApi } from './settingsHarness.js';

// Settings → Manager → Home host moves the Manager the way any chat moves
// (spec/04 § Moving to another host): the ordinary move dialog, the ordinary
// draft screen, then a spawn that continues thread_manager.

test('Home host → pick a host → draft → send continues thread_manager', async ({ page }) => {
  await stubSettingsApi(page, {
    secrets: { claude: [{ id: 'a1', label: 'work', connected: true }] },
  });
  let moved: unknown = null;
  let spawned: Record<string, unknown> | null = null;
  await page.route('**/api/chats/thread_manager/move', async (route) => {
    moved = route.request().postDataJSON();
    await route.fulfill({
      status: 201,
      json: {
        draft: {
          id: 'draft-manager-move',
          hostId: 'd2',
          folder: '/Users/dev/.patch/threads/manager',
          text: 'This continues "manager" — carry on',
          continuedFrom: 'thread_manager',
          updatedAt: 1,
        },
      },
    });
  });
  await page.route('**/api/folders/browse*', (route) =>
    route.fulfill({
      json: { hostId: 'd2', dir: '/Users/dev/.patch/threads/manager', parent: null, entries: [] },
    }),
  );
  await page.route('**/api/chats', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    spawned = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({
      json: { chatId: 'thread_manager', folder: spawned['folder'], status: 'pending' },
    });
  });
  await page.goto(settingsUrl('manager'));
  await addSecondHost(page, {
    chatFolders: { thread_manager: '/Users/dev/.patch/threads/manager' },
  });
  await page.evaluate(() =>
    (
      window as unknown as {
        __presenceStore: {
          getState(): { setHostFolders(h: string, r: string[], x: string[]): void };
        };
      }
    ).__presenceStore
      .getState()
      .setHostFolders('d2', ['/Users/dev/projects/other'], []),
  );

  await expect(page.getByTestId('manager-home')).toContainText('dev-host');
  await page.getByTestId('manager-home-move').click();
  await page.getByTestId('move-chat-host-d2').click();
  await expect(page.getByTestId('move-chat-folder')).toHaveValue(
    '/Users/dev/.patch/threads/manager',
  );
  await page.getByTestId('move-chat-confirm').click();
  await expect
    .poll(() => moved)
    .toEqual({ hostId: 'd2', folder: '/Users/dev/.patch/threads/manager' });

  await expect(page.getByTestId('new-chat-continues')).toBeVisible();
  await expect(page.getByTestId('composer-input')).toHaveValue(/carry on/);
  await page.getByTestId('composer-input').press('Enter');
  await expect.poll(() => spawned).toMatchObject({ hostId: 'd2', continuedFrom: 'thread_manager' });
  await expect(page.getByText('record_refused')).toHaveCount(0);
});
