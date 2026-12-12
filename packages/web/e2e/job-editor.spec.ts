import { test, expect } from '@playwright/test';
import { NEW_JOB, cronJob, editJob, stubEditor } from './support/jobEditor.js';

// The job editor tab as a whole: how it lays out, what it says about unsaved
// work, and how it sits beside the chat it was opened from.

const LONG = 'Patch Updates (Todoist adds + moves/edits + comments → one thread per task)';
const JOB = cronJob({ name: LONG });

test.describe('layout', () => {
  test('the bar is pinned: Save stays on screen however far the form is scrolled', async ({
    page,
  }) => {
    await stubEditor(page, { jobs: [JOB] });
    await page.goto(editJob('j_cron'));
    await expect(page.getByTestId('job-name')).toHaveValue(LONG);
    await page.getByTestId('job-more-toggle').click();
    await page.locator('.je-body').evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(page.getByTestId('job-save')).toBeInViewport();
    await page.locator('.je-body').evaluate((el) => (el.scrollTop = 0));
    await expect(page.getByTestId('job-save')).toBeInViewport();
  });

  test('text in inputs and selects starts at the same x', async ({ page }) => {
    await stubEditor(page, { jobs: [JOB] });
    await page.goto(editJob('j_cron'));
    await expect(page.getByTestId('job-schedule-nl')).toBeVisible();
    const start = (sel: string) =>
      page
        .locator(sel)
        .first()
        .evaluate((el) => {
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          const inner = el.tagName === 'SELECT' ? 4 : 2;
          return r.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft) + inner;
        });
    const input = await start('.je input[data-testid="job-schedule-nl"]');
    const select = await start('.je select[data-testid="job-chat-mode"]');
    expect(Math.abs(input - select)).toBeLessThanOrEqual(0.5);
  });

  test('no visible text is under the 15px floor the job pages hold', async ({ page }) => {
    await stubEditor(page, { jobs: [JOB] });
    await page.goto(editJob('j_cron'));
    await page.getByTestId('job-more-toggle').click();
    await expect(page.getByTestId('more-limits')).toBeVisible();
    const small = await page.evaluate(() => {
      const floor = 15;
      const out: string[] = [];
      for (const el of Array.from(document.querySelectorAll('.je *'))) {
        const own = Array.from(el.childNodes).some(
          (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '',
        );
        if (!own) continue;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        if (parseFloat(style.fontSize) < floor) out.push(`${el.className}: ${el.textContent}`);
      }
      return out;
    });
    expect(small).toEqual([]);
  });

  test('on a phone nothing overflows sideways and the bar is still reachable', async ({ page }) => {
    await page.setViewportSize({ width: 400, height: 850 });
    await stubEditor(page, { jobs: [JOB] });
    await page.goto(editJob('j_cron'));
    await expect(page.getByTestId('job-name')).toHaveValue(LONG);
    await page.getByTestId('job-more-toggle').click();
    const wide = await page.locator('.je-body').evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(wide).toBeLessThanOrEqual(0);
    await expect(page.getByTestId('job-save')).toBeInViewport();
  });
});

test.describe('unsaved changes', () => {
  test('a loaded job and an untouched new job show no indicator', async ({ page }) => {
    await stubEditor(page, { jobs: [JOB] });
    await page.goto(editJob('j_cron'));
    await expect(page.getByTestId('job-name')).toHaveValue(LONG);
    await expect(page.getByTestId('job-editor-unsaved')).toHaveCount(0);
    await page.goto(NEW_JOB);
    await expect(page.getByTestId('job-name')).toBeVisible();
    await expect(page.getByTestId('job-editor-unsaved')).toHaveCount(0);
  });

  test('an edit raises it, undoing the edit clears it and drops the draft', async ({ page }) => {
    await stubEditor(page, { jobs: [cronJob()] });
    await page.goto(editJob('j_cron'));
    const name = page.getByTestId('job-name');
    await name.fill('Renamed');
    await expect(page.getByTestId('job-editor-unsaved')).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('patch.job-drafts.v2'))).toContain(
      'Renamed',
    );
    await name.fill('Culture week');
    await expect(page.getByTestId('job-editor-unsaved')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('patch.job-drafts.v2'))).not.toContain(
      'j_cron',
    );
  });

  test('a reload brings the edit back, and nothing asks first', async ({ page }) => {
    await stubEditor(page, { jobs: [cronJob()] });
    await page.goto(editJob('j_cron'));
    await page.getByTestId('job-name').fill('Half done');
    await page.reload();
    await expect(page.getByTestId('job-name')).toHaveValue('Half done');
    await expect(page.getByTestId('job-editor-unsaved')).toBeVisible();
  });

  test('saving keeps the tab open on the saved state', async ({ page }) => {
    const writes = await stubEditor(page, { jobs: [cronJob()] });
    await page.goto(editJob('j_cron'));
    await page.getByTestId('job-name').fill('Renamed');
    await page.getByTestId('job-save').click();
    await expect.poll(() => writes.patches).toEqual([{ name: 'Renamed' }]);
    await expect(page.getByTestId('job-editor-unsaved')).toHaveCount(0);
    await expect(page.getByTestId('job-name')).toHaveValue('Renamed');
  });

  test('a new job saves into its own tab as the saved job', async ({ page }) => {
    const writes = await stubEditor(page);
    await page.goto(NEW_JOB);
    await page.getByTestId('job-name').fill('Brand new');
    await page.getByTestId('job-schedule-nl').fill('every weekday at 9am');
    await page.getByTestId('job-spawn-prompt').fill('do the thing');
    await page.getByTestId('job-save').click();
    await expect.poll(() => writes.creates.length).toBe(1);
    await expect(page.getByTestId('job-name')).toHaveValue('Brand new');
    await expect(page.getByTestId('job-save')).toHaveText('Save');
    await expect(page.locator('.pane-tab')).toHaveCount(1);
  });

  test('a new job names what is missing only once Save is pressed', async ({ page }) => {
    const writes = await stubEditor(page);
    await page.goto(NEW_JOB);
    await expect(page.locator('.je-error')).toHaveCount(0);
    await page.getByTestId('job-save').click();
    await expect(page.locator('.je-error').first()).toBeVisible();
    expect(writes.creates).toEqual([]);
  });
});

test.describe('group', () => {
  const jobs = [
    cronJob({ id: 'a', name: 'A', group: 'Home' }),
    cronJob({ id: 'b', name: 'B', group: 'Finance' }),
    cronJob({ id: 'c', name: 'C', group: 'Home' }),
  ];

  test('offers every group in use once, then New group… for free text', async ({ page }) => {
    const writes = await stubEditor(page, { jobs });
    await page.goto(editJob('a'));
    const group = page.getByTestId('job-group');
    await expect(group.locator('option')).toHaveText([
      'Ungrouped',
      'Finance',
      'Home',
      'New group…',
    ]);
    await expect(group).toHaveValue('Home');
    await group.selectOption('__new_group__');
    await page.getByTestId('job-group-custom').fill('Watchers');
    await page.getByTestId('job-save').click();
    await expect.poll(() => writes.patches).toEqual([{ group: 'Watchers' }]);
  });
});

test.describe('opened from a chat', () => {
  const LINKED = cronJob({ id: 'job_bus_watch', name: 'Bus watch' });

  test('opens as a tab of the chat, and saving leaves the chat open', async ({ page }) => {
    const writes = await stubEditor(page, { jobs: [LINKED] });
    await page.goto('/app/dev-harness.html?chat=chat_job_open_link');
    await page.getByTestId('tool-call-job-link').click();
    await expect(page.getByTestId('job-name')).toHaveValue('Bus watch');
    await expect(page.locator('.group-view')).toHaveCount(1);
    await expect(page.locator('.pane-tab')).toHaveCount(2);

    await page.getByTestId('job-name').fill('Bus watch (weekdays)');
    await page.getByTestId('job-save').click();
    await expect.poll(() => writes.patches.length).toBe(1);
    await expect(page.locator('.pane-tab')).toHaveCount(2);
    await page.locator('.pane-tab').first().click();
    await expect(page.getByTestId('chat-head')).toHaveCount(1);
  });
});
