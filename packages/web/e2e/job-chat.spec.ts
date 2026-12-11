import { test, expect, type Page } from '@playwright/test';
import { FOLDER, NEW_JOB, cronJob, editJob, stubEditor } from './support/jobEditor.js';

// What the job's chat is told and where it runs: folder, model, skill, and the
// chat options behind More options.

/** Choose a host's project from the job's Folder field, through the shared picker. */
async function pickFolder(page: Page, hostId: string, folder: string): Promise<void> {
  const host = page.getByTestId('job-spawn-folder-host');
  if ((await host.count()) > 0 && (await host.inputValue()) !== hostId) {
    await host.selectOption(hostId);
  } else {
    await page.getByTestId('job-spawn-folder').click();
  }
  await page.getByTestId(`folder-option-${folder}`).click();
}

test.describe('folder', () => {
  const hosts = [
    {
      hostId: 'd1',
      roots: ['/home/tom/projects/alpha'],
      // The second is a thread dir under a relocated patch home: only the path rule can see it.
      recent: ['/daemon-home/threads/manager', '/home/tom/projects/beta'],
    },
  ];

  test('lists real projects and none of patch’s own thread folders', async ({ page }) => {
    await stubEditor(page, { hosts });
    await page.goto(NEW_JOB);
    await page.getByTestId('job-spawn-folder').click();
    const picker = page.getByTestId('folder-popup');
    for (const folder of ['/home/tom/projects/alpha', '/home/tom/projects/beta', FOLDER]) {
      await expect(picker.getByTestId(`folder-option-${folder}`)).toHaveCount(1);
    }
    for (const folder of [
      '/home/tom/.patch/threads/manager',
      '/home/tom/.patch/threads/speakers',
      '/daemon-home/threads/manager',
    ]) {
      await expect(picker.getByTestId(`folder-option-${folder}`)).toHaveCount(0);
    }
    // Any other folder on the host is a typed path or a browse away.
    await expect(picker.getByTestId('folder-browse')).toBeVisible();
  });

  test('a new job starts in the folder last worked in, as a listed option', async ({ page }) => {
    await stubEditor(page, { hosts });
    await page.goto(NEW_JOB);
    const field = page.getByTestId('job-spawn-folder');
    await expect(field).toHaveAttribute('data-host-id', 'd1');
    await expect(field).toHaveAttribute('data-folder', FOLDER);
  });

  test('a custom path is typed and saved with its host', async ({ page }) => {
    const writes = await stubEditor(page, { hosts });
    await page.goto(NEW_JOB);
    await page.getByTestId('job-spawn-folder').click();
    await page.getByTestId('folder-picker-search').fill('/srv/elsewhere');
    await page.getByTestId('folder-picker-search').press('Enter');
    await expect(page.getByTestId('job-spawn-folder')).toHaveAttribute(
      'data-folder',
      '/srv/elsewhere',
    );
    await page.getByTestId('job-name').fill('Custom');
    await page.getByTestId('job-spawn-prompt').fill('go');
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => writes.creates[0]?.['action'])
      .toMatchObject({ hostId: 'd1', folder: '/srv/elsewhere' });
  });
});

test.describe('model', () => {
  const hosts = [
    { hostId: 'd1', roots: ['/home/tom/alpha'], recent: [] },
    { hostId: 'd2', roots: ['/home/tom/beta'], recent: [] },
  ];
  const models = (hostId: string) =>
    hostId === 'd1'
      ? [
          { id: 'claude-opus-5', label: 'Opus 5' },
          { id: 'claude-haiku-4-5', label: 'Haiku 4.5' },
        ]
      : [{ id: 'claude-sonnet-4-6', label: 'Sonnet 4.6' }];

  test('starts on the job default, named, and lists the chosen host’s models', async ({ page }) => {
    await stubEditor(page, { hosts, models });
    await page.goto(NEW_JOB);
    const model = page.getByTestId('job-spawn-model');
    await expect(model).toHaveValue('');
    await expect(model.locator('option[value=""]')).toHaveText('Job default (Opus 5)');
    await pickFolder(page, 'd1', '/home/tom/alpha');
    await expect(model.locator('option[value="claude-haiku-4-5"]')).toHaveCount(1);
  });

  test('moving the job to another host reloads that host’s catalogue', async ({ page }) => {
    await stubEditor(page, { hosts, models });
    await page.goto(NEW_JOB);
    const model = page.getByTestId('job-spawn-model');
    await pickFolder(page, 'd1', '/home/tom/alpha');
    await expect(model.locator('option[value="claude-opus-5"]')).toHaveCount(1);
    await pickFolder(page, 'd2', '/home/tom/beta');
    await expect(model.locator('option[value="claude-sonnet-4-6"]')).toHaveCount(1);
    await expect(model.locator('option[value="claude-opus-5"]')).toHaveCount(0);
  });

  test('an existing chat has no folder or model of its own', async ({ page }) => {
    await stubEditor(page, { hosts, models });
    await page.goto(NEW_JOB);
    await expect(page.getByTestId('job-spawn-model')).toBeVisible();
    await page.getByTestId('job-chat-mode').selectOption('existing');
    await expect(page.getByTestId('job-message-chat')).toBeVisible();
    await expect(page.getByTestId('job-spawn-model')).toHaveCount(0);
    await expect(page.getByTestId('job-spawn-folder')).toHaveCount(0);
  });
});

test.describe('skill', () => {
  test('Open shows the skill’s own file, with its content, ready to edit', async ({ page }) => {
    await stubEditor(page, {
      skills: { skills: ['plant'], paths: { plant: `${FOLDER}/.claude/skills/plant/SKILL.md` } },
    });
    await page.goto(`${NEW_JOB}&fileStub=skill`);
    await expect(page.getByTestId('job-spawn-skill-edit')).toHaveCount(0);
    await page.getByTestId('job-spawn-skill').selectOption('plant');
    await page.getByTestId('job-spawn-skill-edit').click();
    const editor = page.getByTestId('browse-editor');
    await expect(editor).toContainText('SKILL.md');
    await expect(editor).toContainText('Sow what is in season');
    await expect(page.getByTestId('browse-save')).toBeVisible();
  });

  test('says why it cannot open a skill outside the folder, rather than failing on click', async ({
    page,
  }) => {
    await stubEditor(page, {
      skills: { skills: ['plant'], paths: { plant: '/home/tom/.claude/skills/plant.md' } },
    });
    await page.goto(NEW_JOB);
    await page.getByTestId('job-spawn-skill').selectOption('plant');
    const open = page.getByTestId('job-spawn-skill-edit');
    await expect(open).toBeDisabled();
    await expect(open).toHaveAttribute('title', 'skill lives outside this folder');
  });
});

test.describe('chat options', () => {
  const KEYED = cronJob({
    action: {
      type: 'continue',
      hostId: 'd1',
      folder: FOLDER,
      skill: 'app-update',
      key: '{{payload.id}}',
    },
  });

  test('notify on finish is on for a job that says nothing, and writes only when turned off', async ({
    page,
  }) => {
    const writes = await stubEditor(page, { jobs: [KEYED] });
    await page.goto(editJob('j_cron'));
    await page.getByTestId('job-more-toggle').click();
    const notify = page.getByTestId('job-spawn-notify-on-complete');
    await expect(notify).toBeChecked();
    await notify.evaluate((el) => (el as HTMLInputElement).click());
    await expect(page.getByTestId('job-more-toggle')).toContainText('Notify off');
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => writes.patches[0]?.['action'])
      .toMatchObject({ type: 'continue', key: '{{payload.id}}', notifyOnComplete: false });
  });

  test('turned off and on again, the key is dropped rather than written true', async ({ page }) => {
    await stubEditor(page, { jobs: [KEYED] });
    await page.goto(editJob('j_cron'));
    await page.getByTestId('job-more-toggle').click();
    const notify = page.getByTestId('job-spawn-notify-on-complete');
    await notify.evaluate((el) => (el as HTMLInputElement).click());
    await notify.evaluate((el) => (el as HTMLInputElement).click());
    await expect(page.getByTestId('job-editor-unsaved')).toHaveCount(0);
  });

  test('hide chat writes startHidden and keeps the continue key', async ({ page }) => {
    const writes = await stubEditor(page, { jobs: [KEYED] });
    await page.goto(editJob('j_cron'));
    await page.getByTestId('job-more-toggle').click();
    await page.getByTestId('job-spawn-hidden').evaluate((el) => (el as HTMLInputElement).click());
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => writes.patches[0]?.['action'])
      .toMatchObject({ key: '{{payload.id}}', startHidden: true });
    expect(JSON.stringify(writes.patches[0])).not.toContain('"hidden"');
  });

  test('switches are real switches, each on one line with its label', async ({ page }) => {
    await stubEditor(page, { jobs: [KEYED] });
    await page.goto(editJob('j_cron'));
    await page.getByTestId('job-more-toggle').click();
    await expect(page.locator('.je input[type="checkbox"]:not(.toggle-input)')).toHaveCount(0);
    const rows = page.locator('.je .toggle');
    const count = await rows.count();
    expect(count).toBeGreaterThan(3);
    for (let i = 0; i < count; i++) {
      const row = rows.nth(i);
      const track = (await row.locator('.toggle-track').boundingBox())!;
      const box = (await row.boundingBox())!;
      expect(box.height).toBeLessThan(track.height + 12);
    }
  });

  test('an existing chat keeps only the payload switch', async ({ page }) => {
    await stubEditor(page, {
      jobs: [
        cronJob({
          trigger: { type: 'webhook', check: { type: 'none' } },
          action: { type: 'message', chatId: 'chat_bus', prompt: 'ping' },
        }),
      ],
    });
    await page.goto(editJob('j_cron'));
    await page.getByTestId('job-more-toggle').click();
    await expect(page.getByTestId('job-include-payload')).toBeVisible();
    await expect(page.getByTestId('job-spawn-notify-on-complete')).toHaveCount(0);
    await expect(page.getByTestId('job-spawn-hidden')).toHaveCount(0);
  });

  test('a loop needs both its interval and its prompt', async ({ page }) => {
    const writes = await stubEditor(page, { jobs: [KEYED] });
    await page.goto(editJob('j_cron'));
    await page.getByTestId('job-more-toggle').click();
    await page.getByTestId('job-spawn-loop-every').fill('10m');
    await page.getByTestId('job-save').click();
    await expect(page.locator('.je-error')).toHaveCount(1);
    expect(writes.patches).toEqual([]);
    await page.getByTestId('job-spawn-loop-message').fill('check in');
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => writes.patches[0]?.['action'])
      .toMatchObject({ loop: { every: '10m', message: 'check in' } });
  });
});
