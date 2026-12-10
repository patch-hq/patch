import { test, expect, type Page } from '@playwright/test';
import { stubSettingsApi } from './settingsHarness.js';

// spec/14 § Getting started: the card and panel drop steps (saved to the
// account) and hide for good. The first chat's folder question and the empty
// sidebar are covered in NewChatRoute.test.tsx and Sidebar.empty.test.tsx, since
// the harness always has chats and a remembered folder.

const SHOTS = process.env['PATCH_WELCOME_SHOTS'];
const HARNESS = '/app/dev-harness.html?route=/chats/new';

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

test('Getting started: card, panel, dropping a step, hiding for good', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  // The dictation step is done once dictation can run on this device; an engine
  // that needs a key the account lacks (Deepgram) keeps the step open.
  const server = await stubSettingsApi(page, {
    preferences: {
      voiceConfig: { dictation: { phone: 'deepgram', computer: 'deepgram', tidy: false } },
    },
  });
  await page.goto(HARNESS);
  const card = page.getByTestId('getting-started-card');
  await expect(card).toBeVisible();
  await expect(page.getByTestId('getting-started-count')).toContainText('of 5');
  await card.click();
  await expect(page.getByTestId('getting-started')).toBeVisible();
  await expect(page.getByTestId('guide-go-phone')).toHaveText('Pair');
  await expect(page.getByTestId('guide-go-dictation')).toHaveText('Set up');
  await expect(page.getByTestId('guide-go-machine')).toHaveText('Add');
  await shot(page, 'getting-started-panel');
  await page.getByTestId('guide-drop-dictation').click();
  await expect.poll(() => server.patches).toContainEqual({ guideStepsDismissed: ['dictation'] });
  await expect(page.getByTestId('guide-dictation')).toHaveCount(0);
  await page.getByTestId('getting-started-hide-for-good').click();
  await expect.poll(() => server.patches).toContainEqual({ introDismissed: true });
  await expect(page.getByTestId('getting-started-card')).toHaveCount(0);
});
