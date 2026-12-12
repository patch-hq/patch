import { test, expect } from '@playwright/test';
import { settingsUrl, stubSettingsApi } from './settingsHarness.js';

// Settings → Prompts: every instruction Patch gives an AI, in one place. The feature pages show
// each prompt on one line and link here; the editing is here.

test('Prompts: edit the judge text, compare with the default, save, see it Edited, then reset it', async ({
  page,
}) => {
  const server = await stubSettingsApi(page);
  await page.goto(settingsUrl('prompts'));
  const state = page.getByTestId('prompt-goal.judge.core-state');
  await expect(state).toHaveText('Default');
  await page.getByTestId('prompt-goal.judge.core-edit').click();
  const box = page.getByTestId('prompt-goal.judge.core-text');
  // The text is the default; the slots the code fills in are under it.
  await expect(box).toHaveValue(/You are judging whether a stated GOAL has been met/);
  await expect(page.getByTestId('prompt-goal.judge.core-slots')).toContainText('{tools}');
  await box.fill(`${await box.inputValue()}\nAnswer plainly.`);
  await page.getByTestId('prompt-goal.judge.core-compare').click();
  await expect(page.getByTestId('prompt-goal.judge.core-diff').locator('ins')).toContainText(
    'Answer plainly.',
  );
  await page.getByTestId('prompt-goal.judge.core-save').click();
  await expect(state).toHaveText('Edited');
  await expect(page.getByTestId('prompts-filter-Edited')).toHaveText('Edited 1');
  expect(server.patches).toHaveLength(1);
  expect(server.patches[0]).toEqual({
    promptOverrides: {
      'goal.judge.core': {
        text: expect.stringContaining('Answer plainly.'),
        baseHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        editedAt: expect.any(Number),
      },
    },
  });
  await page.getByTestId('prompt-goal.judge.core-edit').click();
  await page.getByTestId('prompt-goal.judge.core-reset').click();
  await expect(state).toHaveText('Default');
  expect(server.patches.at(-1)).toEqual({ promptOverrides: { 'goal.judge.core': null } });
});

test('Prompts: the server’s refusal is shown under the prompt it names', async ({ page }) => {
  await stubSettingsApi(page);
  await page.route('**/api/settings', async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    return route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({
        error: 'invalid_prompt',
        message: 'A prompt was not saved: goal.judge.core: it must keep {tools}',
      }),
    });
  });
  await page.goto(settingsUrl('prompts'));
  await page.getByTestId('prompt-goal.judge.core-edit').click();
  await page.getByTestId('prompt-goal.judge.core-text').fill('No slots here.');
  await page.getByTestId('prompt-goal.judge.core-save').click();
  await expect(page.getByTestId('prompt-goal.judge.core-problem')).toHaveText(
    'it must keep {tools}',
  );
  await expect(page.getByTestId('prompt-goal.judge.core-state')).toHaveText('Default');
});

test('Prompts: search and the Edited filter, and the provider a prompt is not sent to', async ({
  page,
}) => {
  await stubSettingsApi(page, {
    preferences: {
      promptOverrides: { 'note.goal-set': { text: 'Goal: {goal}', baseHash: 'x', editedAt: 1 } },
    },
  });
  await page.goto(settingsUrl('prompts'));
  await page.getByTestId('prompts-filter-Edited').click();
  await expect(page.getByTestId('prompt-note.goal-set')).toBeVisible();
  await expect(page.getByTestId('prompt-goal.judge.core')).toHaveCount(0);
  await page.getByTestId('prompts-filter-All').click();
  await page.getByTestId('prompts-search').fill('tools guidance');
  await expect(page.getByTestId('prompt-agent.tools-guidance')).toBeVisible();
  await expect(page.getByTestId('prompt-agent.tools-guidance-not-sent').first()).toHaveText(
    'Not sent to ACP agent',
  );
});

test('a link from the Goals page lands on the entry', async ({ page }) => {
  await stubSettingsApi(page);
  await page.goto(settingsUrl('goals'));
  await page.getByTestId('prompt-goal.judge.core-open').click();
  await expect(page.getByTestId('settings-prompts-page')).toBeVisible();
  const row = page.getByTestId('prompt-goal.judge.core');
  await expect(row).toHaveAttribute('aria-current', 'location');
  await expect(row).toBeInViewport();
});

test('Agent page: the check-in interval is written in minutes', async ({ page }) => {
  const server = await stubSettingsApi(page);
  await page.goto(settingsUrl('agent'));
  await page.getByTestId('watch-check-in-minutes').fill('15');
  await expect.poll(() => server.patches).toContainEqual({ watchCheckInMinutes: 15 });
});

test('Agent page: each prompt is previewed on one line and links to its entry', async ({
  page,
}) => {
  await stubSettingsApi(page);
  await page.goto(settingsUrl('agent'));
  await expect(page.getByTestId('prompt-agent.watch-check-in-shown')).toContainText(
    'Background task',
  );
  await expect(page.getByTestId('prompt-agent.question-expired-shown')).toContainText(
    'Do not stop',
  );
  for (const id of ['oneshot.link-summary.instruction', 'job.autonomy']) {
    await expect(page.getByTestId(`prompt-${id}`)).toBeVisible();
  }
  await page.getByTestId('prompt-agent.watch-check-in-open').click();
  await expect(page.getByTestId('prompt-agent.watch-check-in')).toHaveAttribute(
    'aria-current',
    'location',
  );
  // The tools and system prompts belong to the provider, on Provider settings.
  await page.goto(settingsUrl('provider-settings'));
  for (const id of ['agent.tools-guidance', 'agent.system-prompt']) {
    await expect(page.getByTestId(`prompt-${id}`)).toBeVisible();
  }
});
