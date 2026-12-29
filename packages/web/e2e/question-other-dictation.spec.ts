import { test, expect, type Locator } from '@playwright/test';
import { fakeMicScript } from './support/fakeMic.js';

// The `Other` box of a question dictates like the composer (spec/07 § Dictation into the composer).

const tap = async (mic: Locator): Promise<void> => {
  await expect(mic).toBeEnabled();
  await mic.evaluate((el) => {
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
};

test('dictated words land in the Other box, not the composer, and the mic sits inside the box', async ({
  page,
}, info) => {
  await page.addInitScript(fakeMicScript());
  await page.route('**/api/voice/transcribe*', (r) =>
    r.fulfill({ json: { transcript: 'a beta channel for the tablet' } }),
  );
  await page.goto('/app/dev-harness.html?chat=chat_question');
  await page.getByTestId('question-other').first().click();
  const input = page.getByTestId('question-other-input');
  const mic = page.getByTestId('question-other-mic');
  await expect(input).toBeFocused();

  const field = (await input.boundingBox())!;
  const button = (await mic.boundingBox())!;
  expect(button.x + button.width).toBeLessThanOrEqual(field.x + field.width);
  expect(button.y).toBeGreaterThanOrEqual(field.y);
  expect(button.y + button.height).toBeLessThanOrEqual(field.y + field.height);

  const card = page.getByTestId('question-card').first();
  await card.screenshot({ path: info.outputPath('rest.png') });
  await input.fill('Use');
  await tap(mic);
  await expect(mic).toHaveClass(/active/);
  await card.screenshot({ path: info.outputPath('listening.png') });
  await tap(mic);
  await expect(input).toHaveValue('Use a beta channel for the tablet');
  await expect(page.getByTestId('composer-input')).toHaveValue('');
  await card.screenshot({ path: info.outputPath('dictated.png') });
});
