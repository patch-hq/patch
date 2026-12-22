import { test, expect, type Page } from '@playwright/test';
import { stubSettingsApi } from './settingsHarness.js';

// "What the agent received", and the link into Settings → Prompts from a note row.
// `chat_furniture` has one of each in its record; `chat_md` stands in for an ACP chat.

const FURNITURE = '/app/dev-harness.html?chat=chat_furniture';
const PLAIN = '/app/dev-harness.html?chat=chat_md';
const SHA = 'a'.repeat(64);

async function serveContext(page: Page, chatId: string, body: unknown): Promise<void> {
  await page.route(`**/api/chats/${chatId}/context**`, (route) => {
    if (route.request().url().includes('/context/blob/')) {
      return route.fulfill({ contentType: 'text/plain', body: 'RULE ON THESE GOALS' });
    }
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
  });
}

test('a note row links to the prompt it is', async ({ page }) => {
  await stubSettingsApi(page);
  await page.goto(FURNITURE);
  await page.getByTestId('note-prompt-link').click();
  await expect(page.getByTestId('settings-prompts')).toBeVisible();
  const row = page.getByTestId('prompt-note.periodic-reminder');
  await expect(row).toHaveAttribute('aria-current', 'location');
  await expect(row).toBeInViewport();
});

test('the panel for an ACP chat marks what was not sent, and a capture that failed', async ({
  page,
}) => {
  await stubSettingsApi(page);
  await serveContext(page, 'chat_md', {
    chatId: 'chat_md',
    context: {
      seq: 3,
      hash: 'h',
      manifest: {
        provider: 'acp',
        capturedAt: 1_700_000_000_000,
        items: [
          {
            id: 'prompt.agent.tools-guidance',
            kind: 'not_sent',
            owner: 'patch',
            grade: 'exact',
            label: 'Patch tools guidance',
            source: '',
            promptId: 'agent.tools-guidance',
            reason: 'ACP agents take no system prompt',
          },
          {
            id: 'file.memory',
            kind: 'file',
            owner: 'user',
            grade: 'listed',
            label: 'MEMORY.md',
            source: '/work/.claude/MEMORY.md',
            error: 'EACCES: permission denied',
          },
          {
            id: 'provider.preset',
            kind: 'provider',
            owner: 'provider',
            grade: 'not_visible',
            label: 'The agent’s own prompt',
            source: '',
          },
        ],
      },
    },
    captures: [{ seq: 3, hash: 'h', capturedAt: 1_700_000_000_000 }],
  });
  await page.goto(PLAIN);
  await page.getByTestId('action-more').click();
  await page.getByTestId('head-menu-context').click();
  await expect(page.getByTestId('context-item-prompt.agent.tools-guidance-grade')).toHaveText(
    'Not sent',
  );
  await expect(page.getByTestId('context-item-prompt.agent.tools-guidance-reason')).toHaveText(
    'ACP agents take no system prompt',
  );
  await expect(page.getByTestId('context-item-file.memory-grade')).toHaveText('Unavailable');
  await expect(page.getByTestId('context-item-file.memory-error')).toContainText('EACCES');
  await expect(page.getByTestId('context-item-provider.preset-grade')).toHaveText('Not visible');
  await page.getByTestId('context-item-prompt.agent.tools-guidance-prompt').click();
  await expect(page.getByTestId('prompt-agent.tools-guidance')).toHaveAttribute(
    'aria-current',
    'location',
  );
});
