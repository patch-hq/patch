import { test, expect } from '@playwright/test';
import { NEW_JOB, cronJob, editJob, stubEditor } from './support/jobEditor.js';

const LONG = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of a real prompt.`).join('\n');

test.describe('the prompt box in the editor', () => {
  test('is tall enough to write in, and can be dragged taller but never wider', async ({
    page,
  }) => {
    await stubEditor(page);
    await page.goto(NEW_JOB);
    const prompt = page.getByTestId('job-spawn-prompt');
    const single = (await page.getByTestId('job-name').boundingBox())!.height;
    const box = (await prompt.boundingBox())!;
    expect(box.height).toBeGreaterThan(single * 4);
    const resize = await prompt.evaluate((el) => getComputedStyle(el).resize);
    expect(resize).toBe('vertical');
  });

  test('a long prompt scrolls inside its box and does not strand Save', async ({ page }) => {
    await stubEditor(page);
    await page.goto(NEW_JOB);
    await page.getByTestId('job-spawn-prompt').fill(LONG);
    await expect(page.getByTestId('job-save')).toBeInViewport();
  });

  test('an existing chat’s prompt gets the same box', async ({ page }) => {
    await stubEditor(page);
    await page.goto(NEW_JOB);
    await page.getByTestId('job-chat-mode').selectOption('existing');
    const box = (await page.getByTestId('job-spawn-prompt').boundingBox())!;
    expect(box.height).toBeGreaterThan(150);
  });

  test('the toolbar formats the selection, and Preview renders it', async ({ page }) => {
    await stubEditor(page);
    await page.goto(NEW_JOB);
    const prompt = page.getByTestId('job-spawn-prompt');
    await prompt.fill('make it loud');
    await prompt.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(8, 12));
    await page.getByRole('button', { name: 'Bold' }).click();
    await expect(prompt).toHaveValue('make it **loud**');
    await page.getByRole('button', { name: 'Bulleted list' }).click();
    await expect(prompt).toHaveValue('- make it **loud**');
    await page.getByTestId('job-spawn-prompt-preview-tab').click();
    await expect(page.getByTestId('job-spawn-prompt-preview').locator('strong')).toHaveText('loud');
    await expect(page.getByTestId('job-spawn-prompt-preview').locator('li')).toHaveCount(1);
  });

  test('Find steps through matches', async ({ page }) => {
    await stubEditor(page);
    await page.goto(NEW_JOB);
    await page.getByTestId('job-spawn-prompt').fill('alpha beta alpha gamma alpha');
    await page.getByTestId('job-spawn-prompt-find-toggle').click();
    await page.getByTestId('job-spawn-prompt-find-input').fill('alpha');
    await expect(page.getByTestId('job-spawn-prompt-find-count')).toHaveText('1 of 3');
    await page.getByTestId('job-spawn-prompt-find-next').click();
    await expect(page.getByTestId('job-spawn-prompt-find-count')).toHaveText('2 of 3');
    // Enter in the find box steps; it must not submit the form.
    const writes = await stubEditor(page);
    await page.getByTestId('job-spawn-prompt-find-input').press('Enter');
    await expect(page.getByTestId('job-spawn-prompt-find-count')).toHaveText('3 of 3');
    expect(writes.creates).toEqual([]);
  });
});

test.describe('the prompt tab', () => {
  test('expand opens it beside the editor with the same text, and Done goes back', async ({
    page,
  }) => {
    const writes = await stubEditor(page, { jobs: [cronJob()] });
    await page.goto(editJob('j_cron'));
    await page.getByTestId('job-spawn-prompt').fill('A rewritten prompt.');
    await page.getByTestId('job-prompt-expand').click();

    const tab = page.getByTestId('job-prompt-tab');
    await expect(tab).toBeVisible();
    await expect(tab.getByRole('heading')).toHaveText('Prompt · Culture week');
    const big = page.getByTestId('job-prompt');
    await expect(big).toHaveValue('A rewritten prompt.');
    const box = (await big.boundingBox())!;
    expect(box.height).toBeGreaterThan(400);

    await big.fill('A rewritten prompt, and more.');
    await page.getByTestId('job-prompt-done').click();
    await expect(page.getByTestId('job-prompt-tab')).toHaveCount(0);
    await expect(page.getByTestId('job-spawn-prompt')).toHaveValue('A rewritten prompt, and more.');
    await expect(page.getByTestId('job-editor-unsaved')).toBeVisible();

    await page.getByTestId('job-save').click();
    await expect
      .poll(() => writes.patches[0]?.['action'])
      .toMatchObject({ prompt: 'A rewritten prompt, and more.' });
  });

  test('a new job’s prompt can be written there before the job exists', async ({ page }) => {
    const writes = await stubEditor(page);
    await page.goto(NEW_JOB);
    await page.getByTestId('job-name').fill('Drafted');
    await page.getByTestId('job-prompt-expand').click();
    await page.getByTestId('job-prompt').fill('written in the tab');
    await page.getByTestId('job-prompt-done').click();
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => writes.creates[0]?.['action'])
      .toMatchObject({ prompt: 'written in the tab' });
  });

  test('on a phone it fills the screen and Done is reachable', async ({ page }) => {
    await page.setViewportSize({ width: 400, height: 850 });
    await stubEditor(page, { jobs: [cronJob()] });
    await page.goto(editJob('j_cron'));
    await page.getByTestId('job-prompt-expand').click();
    await expect(page.getByTestId('job-prompt-done')).toBeInViewport();
    const wide = await page
      .getByTestId('job-prompt-tab')
      .evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(wide).toBeLessThanOrEqual(0);
  });
});
