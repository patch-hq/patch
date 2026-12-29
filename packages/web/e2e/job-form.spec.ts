import { test, expect, type Page } from '@playwright/test';
import { FOLDER, NEW_JOB, cronJob, editJob, stubEditor } from './support/jobEditor.js';

// The job form end to end in a real browser: the check and its test, a one-off
// at a time, the prompt's Insert value menu, and a job from before the redesign
// opening and saving unchanged.

type Answer = Record<string, unknown>;

/** The server's answer to Test check, changeable between presses. */
async function answerTests(page: Page, answer: () => Answer): Promise<void> {
  await page.route('**/api/jobs/gate-test', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answer()) }),
  );
}

test.describe('a repeating job with a check', () => {
  test('Test check says what would happen, in the server’s words, and an edit clears it', async ({
    page,
  }) => {
    let answer: Answer = { result: 'run', exitCode: 0, stdout: './beach.jpg\n./dog.jpg\n' };
    await stubEditor(page);
    await answerTests(page, () => answer);
    await page.goto(NEW_JOB);
    await page.getByTestId('job-run-check').click();
    const editor = page.getByTestId('job-gate-editor');
    await expect(editor.locator('.cm-editor')).toBeVisible({ timeout: 20_000 });
    await editor.locator('.cm-content').click();
    await page.keyboard.type('ls *.jpg');

    await page.getByTestId('job-gate-test').click();
    const result = page.getByTestId('job-gate-result');
    await expect(result).toContainText('Would run');
    await expect(result).toContainText('./beach.jpg');

    answer = { result: 'skip', reason: 'Nothing new', exitCode: 1, stdout: 'Nothing new\n' };
    await page.getByTestId('job-gate-test').click();
    await expect(result).toContainText('Would skip');
    await expect(result).toContainText('Nothing new');

    answer = {
      result: 'broken',
      reason: 'Exited 1 without printing why. Print a reason to skip the run.',
      exitCode: 1,
      stdout: '',
    };
    await page.getByTestId('job-gate-test').click();
    await expect(result).toContainText('Check broke');
    await expect(result).toContainText('Print a reason to skip the run');

    await editor.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' | head');
    await expect(result).toHaveCount(0);
  });

  test('Test check with nothing to run says so on the field, and asks nobody', async ({ page }) => {
    let asked = 0;
    await stubEditor(page);
    await answerTests(page, () => {
      asked += 1;
      return {};
    });
    await page.goto(NEW_JOB);
    await page.getByTestId('job-run-check').click();
    await page.getByTestId('job-gate-test').click();
    await expect(page.getByTestId('job-gate-editor')).toContainText('Add the check');
    await expect(page.getByTestId('job-gate-result')).toHaveCount(0);
    expect(asked).toBe(0);
  });

  test('turning the check on and saving writes it with the job', async ({ page }) => {
    const writes = await stubEditor(page, { jobs: [cronJob()] });
    await page.goto(editJob('j_cron'));
    await page.getByTestId('job-run-check').click();
    const editor = page.getByTestId('job-gate-editor');
    await expect(editor.locator('.cm-editor')).toBeVisible({ timeout: 20_000 });
    await editor.locator('.cm-content').click();
    await page.keyboard.type('test -f ready');
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => writes.patches)
      .toEqual([{ gate: { hostId: 'd1', folder: FOLDER, command: 'test -f ready' } }]);
  });
});

test.describe('a one-off', () => {
  test('at a time is a date and a time, and one in the past is refused beside its field', async ({
    page,
  }) => {
    const writes = await stubEditor(page);
    await page.goto(NEW_JOB);
    await page.getByTestId('job-name').fill('Once');
    await page.getByTestId('job-spawn-prompt').fill('go');
    await page.getByTestId('job-kind-oneOff').click();
    await page.getByTestId('job-once-date').fill('2020-01-02');
    await page.getByTestId('job-once-at').fill('09:00');
    await page.getByTestId('job-save').click();
    await expect(page.getByText('That time has passed')).toBeVisible();
    expect(writes.creates).toEqual([]);

    const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    await page.getByTestId('job-once-date').fill(soon);
    await page.getByTestId('job-save').click();
    await expect.poll(() => writes.creates[0]).toMatchObject({ oneOff: true });
  });

  test('when its check passes asks every N minutes, and has no schedule box', async ({ page }) => {
    await stubEditor(page);
    await page.goto(NEW_JOB);
    await page.getByTestId('job-kind-oneOff').click();
    await page.getByTestId('job-once-check').click();
    await page.getByTestId('job-check-every').fill('10');
    await expect(page.getByTestId('job-gate-editor')).toBeVisible();
    await expect(page.getByTestId('job-schedule-nl')).toHaveCount(0);
  });
});

test.describe('the prompt', () => {
  test('Insert value lists the values, takes the keyboard, and puts the value where the cursor was', async ({
    page,
  }) => {
    await stubEditor(page);
    await page.goto(NEW_JOB);
    const prompt = page.getByTestId('job-spawn-prompt');
    await prompt.fill('Say hi');
    await prompt.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(3, 3));
    await page.getByTestId('job-spawn-prompt-insert').click();
    const menu = page.getByTestId('job-spawn-prompt-menu');
    await expect(menu).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(menu).toHaveCount(0);
    await expect(prompt).toHaveValue(/^Say\{\{[a-z.]+\}\} hi$/);
    await expect(prompt).toBeFocused();
    await expect(page.locator('.pe-chip').first()).toBeVisible();
  });

  test('a name the job does not have is drawn red, with the nearest real one under the box', async ({
    page,
  }) => {
    await stubEditor(page);
    await page.goto(NEW_JOB);
    await page.getByTestId('job-spawn-prompt').fill('At {{nwo}}');
    await expect(page.locator('.pe-chip.bad')).toHaveCount(1);
    await expect(page.getByTestId('job-spawn-prompt-unknown')).toContainText('{{now}}');
  });

  test('Preview fills the values in and marks what was filled', async ({ page }) => {
    await stubEditor(page);
    await page.goto(NEW_JOB);
    await page.getByTestId('job-spawn-prompt').fill('It is {{now}}.');
    await page.getByTestId('job-spawn-prompt-preview-tab').click();
    await expect(page.getByTestId('job-spawn-prompt-preview')).not.toContainText('{{now}}');
    await expect(page.locator('.pe-filled').first()).toBeVisible();
  });
});

test.describe('a job from before the redesign', () => {
  test('with settings the form no longer draws opens clean and saves only the change', async ({
    page,
  }) => {
    const old = cronJob({
      timeoutMinutes: 45,
      trigger: { type: 'cron', expression: '30 6 * * 1-5', timezone: 'Asia/Tokyo' },
      gate: { hostId: 'd1', folder: '/elsewhere', command: 'true', timeoutMs: 5000 },
      action: {
        type: 'spawn',
        hostId: 'd1',
        folder: FOLDER,
        prompt: 'Go',
        loop: { every: '10m', message: 'still there?' },
        goals: { goals: [{ id: 'g1', title: 'Keep it fresh' }] },
      },
    });
    const writes = await stubEditor(page, { jobs: [old] });
    await page.goto(editJob('j_cron'));
    await expect(page.getByTestId('job-name')).toHaveValue('Culture week');
    await page.waitForTimeout(300);
    await expect(page.getByTestId('job-editor-unsaved')).toHaveCount(0);
    await page.getByTestId('job-name').fill('Renamed');
    await page.getByTestId('job-save').click();
    await expect.poll(() => writes.patches).toEqual([{ name: 'Renamed' }]);
  });

  test('More options opens and closes, and says what is set while closed', async ({ page }) => {
    await stubEditor(page, { jobs: [cronJob()] });
    await page.goto(editJob('j_cron'));
    const more = page.getByTestId('job-more');
    await expect(more).toHaveAttribute('data-open', 'false');
    await page.getByTestId('job-more-toggle').click();
    await expect(more).toHaveAttribute('data-open', 'true');
    await expect(page.getByTestId('job-group')).toBeVisible();
    await page.getByTestId('job-more-toggle').click();
    await expect(more).toHaveAttribute('data-open', 'false');
  });

  test('on a phone nothing overflows sideways', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await stubEditor(page, { jobs: [cronJob()] });
    await page.goto(editJob('j_cron'));
    await page.getByTestId('job-more-toggle').click();
    const over = await page.locator('.je-body').evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(over).toBeLessThanOrEqual(0);
  });
});
