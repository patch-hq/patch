import { test, expect } from '@playwright/test';
import { setClaudeSettings, settingsUrl, stubSettingsApi, wsSent } from './settingsHarness.js';

// Real-browser e2e for a host's Claude Code memory entries (Settings →
// Memories): spec/02 § Claude Code settings. The settings.json editor is not on
// the Hosts page any more; its own page brings its end-to-end tests back.
const MEMORIES = settingsUrl('memories');

const FEEDBACK = {
  project: 'portfolio',
  file: 'feedback_tests.md',
  name: 'feedback_tests',
  description: 'write real tests, not manual clicking',
  memoryType: 'feedback',
  body: 'Write real tests.',
};

test.describe('Settings → Memories → Claude Code memory', () => {
  test.beforeEach(async ({ page }) => {
    await stubSettingsApi(page);
  });

  test('removing a memory entry asks, then sends host.claude_memory_delete naming it', async ({
    page,
  }) => {
    await page.goto(MEMORIES);
    await setClaudeSettings(page, [FEEDBACK]);
    await page.getByTestId('host-d1-memory-portfolio-feedback_tests.md-remove').click();
    await expect(page.getByTestId('confirm-modal')).toContainText('feedback_tests');
    await page.getByTestId('confirm-ok').click();
    await expect.poll(async () => (await wsSent(page)).length).toBeGreaterThan(0);
    expect(await wsSent(page)).toContainEqual({
      type: 'host.claude_memory_delete',
      hostId: 'd1',
      project: 'portfolio',
      file: 'feedback_tests.md',
    });
  });

  test('says there are no memory entries rather than showing an empty list', async ({ page }) => {
    await page.goto(MEMORIES);
    await setClaudeSettings(page, []);
    await expect(page.getByTestId('host-d1-memory-empty')).toBeVisible();
  });
});
