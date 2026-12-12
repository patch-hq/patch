import { test, expect } from '@playwright/test';
import { groups, tabs } from './support/layout';

// A layout saved by the group/pane model (`patch.layout.v2`) becomes the new one on first
// load, is saved under the new key, and survives a reload from there.

const V2 = {
  focusedGroupId: 'G2',
  groups: [
    {
      id: 'G1',
      size: 0.5,
      activePaneId: 'P1',
      root: {
        type: 'leaf',
        id: 'P1',
        activeTabId: 'T1',
        tabs: [{ id: 'T1', descriptor: { kind: 'chat', chatId: 'chat_bus' } }],
      },
    },
    {
      id: 'G2',
      size: 0.5,
      activePaneId: 'P2',
      root: {
        type: 'leaf',
        id: 'P2',
        activeTabId: 'T3',
        tabs: [
          { id: 'T2', descriptor: { kind: 'chat', chatId: 'chat_md' } },
          { id: 'T3', descriptor: { kind: 'page', page: 'jobs' } },
        ],
      },
    },
  ],
};

test('a v2 layout is migrated on first load, then saved and reloaded as v4', async ({ page }) => {
  await page.addInitScript((v2) => {
    if (!localStorage.getItem('patch.layout.v4')) {
      localStorage.setItem('patch.layout.v2', JSON.stringify(v2));
    }
  }, V2);
  await page.goto('/app/dev-harness.html?route=/jobs');

  await expect(groups(page)).toHaveCount(2);
  await expect(tabs(page)).toHaveCount(3);
  await expect(page.locator('.pane-tab.active')).toHaveCount(2);
  await expect(page.locator('.tab-row-focused .pane-tab.active')).toContainText('Jobs');
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('patch.layout.v4')))
    .not.toBeNull();

  await page.reload();
  await expect(groups(page)).toHaveCount(2);
  await expect(tabs(page)).toHaveCount(3);
});
