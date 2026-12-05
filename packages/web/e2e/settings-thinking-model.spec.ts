import { test, expect } from '@playwright/test';
import { DEFAULT_VOICE_AGENT } from '@patch/wire/audio';
import { reportHost, settingsUrl, stubSettingsApi } from './settingsHarness.js';

// Settings → Voice calls → Local voice agent: the Thinking model is one
// dropdown, its list searchable and grouped by provider (spec/14 § Voice).

test('the Thinking model is one dropdown whose list is grouped by provider and searchable', async ({
  page,
}) => {
  await stubSettingsApi(page, {
    preferences: { callMode: 'proxy', voiceAgent: { ...DEFAULT_VOICE_AGENT, provider: 'local' } },
    secrets: {
      claude: [{ id: 'a1', label: 'Default', connected: true }],
      providerKeys: [
        { id: 'openai', set: true, last4: 'abcd' },
        { id: 'anthropic', set: true, last4: 'efgh' },
        { id: 'gemini', set: false },
        { id: 'groq', set: false },
      ],
    },
  });
  await page.goto(settingsUrl('voice'));
  await reportHost(page, {
    voiceCatalog: {
      openai: {
        at: 1,
        localModels: [
          { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
          { id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini' },
          { id: 'gpt-4o', label: 'gpt-4o' },
        ],
      },
      anthropic: {
        at: 1,
        localModels: [
          { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
          { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
        ],
      },
    },
  });
  const trigger = page.getByTestId('voice-local-model-trigger');
  await expect(trigger).toContainText('GPT-6 Luna');
  await expect(page.getByTestId('voice-local-model-gemini-addkey')).toBeVisible();
  await trigger.click();
  const list = page.getByTestId('voice-local-model-list');
  await expect(list).toBeVisible();
  await expect(list.locator('.model-group-label')).toHaveText([
    'OpenAI',
    'Anthropic',
    'Claude (subscription) · Slower to start',
  ]);
  await page.screenshot({ path: 'test-results/thinking-model-open.png' });
  await page.getByTestId('voice-local-model-search').fill('opus');
  await expect(list.getByRole('option')).toHaveText(['Claude Opus 5.5', 'Claude Opus 5.5']);
  await page.getByTestId('voice-local-model-anthropic-claude-opus-5-5').click();
  await expect(list).toBeHidden();
});
