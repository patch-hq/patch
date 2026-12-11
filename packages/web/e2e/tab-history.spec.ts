import { test, expect } from '@playwright/test';
import {
  groups,
  newGroup,
  settleInitialFocus,
  shownByGroup,
  tabNamed,
  tabs,
} from './support/layout';

// One app-wide Back/Forward list of selections (spec/14 § Back and Forward): a swap, a group
// switch and a page opened inside Jobs are each one step, and Back restores the workspace
// with its tabs.

const HARNESS = '/app/dev-harness.html?chat=chat_bus';

test('Back and Forward step across a group swap', async ({ page }) => {
  await page.goto(HARNESS);
  const first = await tabs(page).first().innerText();

  await page.getByTestId('chat-row-chat_md').click();
  await expect(tabNamed(page, 'July Seasonal Food')).toHaveCount(1);
  await expect(tabs(page)).toHaveCount(1);

  await page.getByTestId('nav-back').click();
  await expect(tabs(page).first()).toHaveText(first);

  await page.getByTestId('nav-forward').click();
  await expect(tabNamed(page, 'July Seasonal Food')).toHaveCount(1);
  await expect(page.getByTestId('nav-forward')).toBeDisabled();
});

test('opening after Back drops the forward history', async ({ page }) => {
  await page.goto(HARNESS);
  await page.getByTestId('chat-row-chat_md').click();
  await page.getByTestId('nav-back').click();
  await expect(page.getByTestId('nav-forward')).toBeEnabled();

  await page.getByTestId('chat-row-chat_table').click();
  await expect(tabNamed(page, 'Tea prices')).toHaveCount(1);
  await expect(page.getByTestId('nav-forward')).toBeDisabled();
});

test('Back restores the previous chat with the tabs it had', async ({ page }) => {
  await page.goto(HARNESS);
  await page.getByTestId('chat-row-chat_table').click({ button: 'middle' });
  await page.getByTestId('nav-jobs').click({ button: 'middle' });
  await expect(tabs(page)).toHaveCount(3);

  await page.getByTestId('chat-row-chat_md').click();
  await expect(tabs(page)).toHaveCount(1);

  await page.getByTestId('nav-back').click();
  await expect(tabs(page)).toHaveCount(3);
  await expect(tabs(page).last()).toHaveAttribute('aria-selected', 'true');
});

test('Back goes to the group that was focused, switching groups', async ({ page }) => {
  await page.goto(HARNESS);
  await settleInitialFocus(page);
  await newGroup(page);
  await page.getByTestId('chat-row-chat_md').click();
  await expect(groups(page).nth(1)).toHaveAttribute('data-focused', 'true');

  await page.getByTestId('nav-back').click();
  await expect(groups(page).nth(1)).toHaveAttribute('data-focused', 'true');
  expect(await shownByGroup(page)).toEqual(['chat:chat_bus', 'newChat']);

  await page.getByTestId('nav-forward').click();
  expect(await shownByGroup(page)).toEqual(['chat:chat_bus', 'chat:chat_md']);
});

test('Jobs → a job is a step inside Jobs, and Back returns to the list', async ({ page }) => {
  await page.route('**/api/jobs**', (route) => {
    const url = route.request().url();
    const body = url.includes('/queue')
      ? { concurrency: null, inFlight: [], queued: [] }
      : url.includes('/runs')
        ? { runs: [] }
        : {
            jobs: [
              {
                id: 'j1',
                name: 'Nightly',
                enabled: true,
                trigger: { type: 'cron', expression: '0 9 * * *' },
                filter: null,
                action: { type: 'spawn', hostId: 'h', folder: '/', prompt: 'x' },
                createdAt: 1,
                updatedAt: 1,
              },
            ],
          };
    return route.fulfill({ json: body });
  });
  await page.goto(HARNESS);
  await page.getByTestId('nav-jobs').click();
  await expect(page.getByTestId('nav-jobs')).toHaveClass(/active/);
  await page.getByTestId('job-j1').click();
  expect(await shownByGroup(page)).toEqual(['jobRuns']);
  await expect(tabs(page)).toHaveCount(1);

  await page.getByTestId('nav-back').click();
  expect(await shownByGroup(page)).toEqual(['jobs']);
  await expect(page.getByTestId('nav-jobs')).toHaveClass(/active/);

  await page.getByTestId('nav-back').click();
  expect(await shownByGroup(page)).toEqual(['chat:chat_bus']);
});
