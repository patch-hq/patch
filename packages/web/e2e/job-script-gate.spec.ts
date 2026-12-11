import { test, expect } from '@playwright/test';
import { NEW_JOB, editJob, stubEditor } from './support/jobEditor.js';

// A `script` job is a GATE (@patch/wire `ScriptAction`): it fires on a tight
// cron and decides whether there is work worth an agent turn. Its command is a
// whole script, handed to `bash -lc`, which a four-row textarea cannot show.
// These exercise the editor side against real Monaco; what each fire decided
// is shown by the runs tab.

const FOLDER = '/home/claude-dev/projects/portfolio';
const JOB_ID = 'j_01M2587S0RCVM6ET399PTNB7Z8';

const GATE = [
  '#!/usr/bin/env bash',
  '# Foreman gate. Prints its verdict on every fire.',
  'set -euo pipefail',
  '',
  'QUIET_FROM=23',
  'AUDIT_HOUR=21',
  'echo "not due — holding"',
].join('\n');

const SCRIPT_JOB = {
  id: JOB_ID,
  name: 'Foreman: 15-min gate',
  enabled: true,
  trigger: { type: 'cron', expression: '*/15 * * * *', timezone: 'Europe/London' },
  filter: null,
  action: {
    type: 'script',
    hostId: 'd1',
    folder: FOLDER,
    command: GATE,
    timeoutMs: 120_000,
  },
  concurrency: 1,
  createdAt: 1,
  updatedAt: 1,
};

/** The same watcher written the right way round: a gate decides, a spawn works. */
const GATED_JOB = {
  id: JOB_ID,
  name: 'Foreman',
  enabled: true,
  trigger: { type: 'cron', expression: '*/15 * * * *', timezone: 'Europe/London' },
  filter: null,
  gate: { hostId: 'd1', folder: FOLDER, command: GATE, timeoutMs: 120_000 },
  action: { type: 'spawn', hostId: 'd1', folder: FOLDER, skill: 'foreman' },
  concurrency: 1,
  createdAt: 1,
  updatedAt: 1,
};

const HOSTS = [{ hostId: 'd1', roots: [FOLDER], recent: [] }];
const GATE_SWITCH = '.je label.toggle:has([data-testid="job-gate-on"])';

test.describe('script job — the command', () => {
  test('is a real code editor that Edit grows to working height', async ({ page }) => {
    await stubEditor(page, { jobs: [SCRIPT_JOB], hosts: HOSTS });
    await page.goto(editJob(JOB_ID));
    await expect(page.getByTestId('job-name')).toHaveValue(SCRIPT_JOB.name);

    const editor = page.getByTestId('job-script-editor');
    const monaco = editor.locator('.monaco-editor');
    await expect(monaco).toBeVisible({ timeout: 20_000 });
    await expect(editor.getByText('QUIET_FROM=23')).toBeVisible();
    await expect(page.getByTestId('group-instructions')).toHaveCount(0);

    const body = editor.locator('.job-script-editor-body');
    const collapsed = (await body.boundingBox())?.height ?? 0;
    expect(collapsed).toBeGreaterThan(0);
    await page.getByTestId('job-script-expand').click();
    await expect(page.getByTestId('job-script-expand')).toHaveText('Collapse');
    await expect
      .poll(async () => (await body.boundingBox())?.height ?? 0)
      .toBeGreaterThan(collapsed);
    // Collapsed or expanded it is the same editable editor: proved by typing, as
    // Monaco keeps a readonly textarea of its own.
    await monaco.locator('.view-lines').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\nTYPED_OK=1');
    await expect(editor).toContainText('TYPED_OK=1');
  });

  test('a script needs a command, not a skill or prompt', async ({ page }) => {
    const writes = await stubEditor(page, {
      jobs: [{ ...SCRIPT_JOB, action: { ...SCRIPT_JOB.action, command: 'echo hi' } }],
      hosts: HOSTS,
    });
    await page.goto(editJob(JOB_ID));
    const editor = page.getByTestId('job-script-editor');
    await editor.locator('.view-lines').click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Backspace');
    await page.getByTestId('job-save').click();
    await expect(page.locator('.je-error').first()).toBeVisible();
    expect(writes.patches).toEqual([]);
  });
});

test.describe('gated job — the decision and the work are separate', () => {
  test('the gate is its own section, editable, with its exit-code contract', async ({ page }) => {
    await stubEditor(page, { jobs: [GATED_JOB], hosts: HOSTS });
    await page.goto(editJob(JOB_ID));
    await expect(page.getByTestId('job-name')).toHaveValue('Foreman');
    await expect(page.getByTestId('job-more-toggle')).toContainText('Check command');
    await page.getByTestId('job-more-toggle').click();

    await expect(page.getByTestId('job-gate-on')).toBeChecked();
    await expect(page.getByTestId('job-gate-folder')).toHaveAttribute('data-host-id', 'd1');
    await expect(page.getByTestId('job-gate-folder')).toHaveAttribute('data-folder', FOLDER);
    await expect(page.getByTestId('job-gate-timeout')).toHaveValue('120000');
    const editor = page.getByTestId('job-gate-editor');
    await expect(editor.locator('.monaco-editor')).toBeVisible({ timeout: 20_000 });
    await expect(editor).toContainText('QUIET_FROM=23');
    await expect(editor.getByText('Command')).toHaveAttribute('title', /Exit 1.*must print why/);
    // The action is still the job's own.
    await expect(page.getByTestId('job-chat-mode')).toHaveValue('spawn');
  });

  test('unticking the gate posts gate: null, so it actually clears', async ({ page }) => {
    const writes = await stubEditor(page, { jobs: [GATED_JOB], hosts: HOSTS });
    await page.goto(editJob(JOB_ID));
    await page.getByTestId('job-more-toggle').click();
    await page.locator(GATE_SWITCH).click();
    await expect(page.getByTestId('job-gate-editor')).toHaveCount(0);
    await page.getByTestId('job-save').click();
    // Omitting the key would leave the stored gate in place.
    await expect.poll(() => writes.patches).toEqual([{ gate: null }]);
  });

  test('a new job can be given a gate from scratch, asked in the action’s folder', async ({
    page,
  }) => {
    const writes = await stubEditor(page, { skills: { skills: ['foreman'] }, hosts: HOSTS });
    await page.goto(NEW_JOB);
    await page.getByTestId('job-name').fill('new watcher');
    await page.getByTestId('job-more-toggle').click();
    await expect(page.getByTestId('job-gate-editor')).toHaveCount(0);
    await page.locator(GATE_SWITCH).click();
    const editor = page.getByTestId('job-gate-editor');
    await expect(editor.locator('.monaco-editor')).toBeVisible({ timeout: 20_000 });
    const spawn = page.getByTestId('job-spawn-folder');
    await expect(page.getByTestId('job-gate-folder')).toHaveAttribute(
      'data-folder',
      (await spawn.getAttribute('data-folder')) ?? '',
    );
    await expect(page.getByTestId('job-gate-folder')).toHaveAttribute(
      'data-host-id',
      (await spawn.getAttribute('data-host-id')) ?? '',
    );
    await editor.locator('.view-lines').click();
    await page.keyboard.type('test -s queue || exit 1');
    await page.getByTestId('job-spawn-skill').selectOption('foreman');
    await page.getByTestId('job-save').click();
    await expect.poll(() => writes.creates.length).toBe(1);
    const body = writes.creates[0] as {
      gate: { command: string; folder: string; hostId: string };
      action: { folder: string; hostId: string };
    };
    expect(body.gate.command).toContain('test -s queue || exit 1');
    expect(body.gate.folder).toBe(body.action.folder);
    expect(body.gate.hostId).toBe(body.action.hostId);
  });
});
