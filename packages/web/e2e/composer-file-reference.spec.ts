import { expect, test } from '@playwright/test';
import { fakeHost } from './support/hostFiles.js';

// spec/14 § File references. The harness answers a name search from a few files of its own.
const CHAT = '/app/dev-harness.html?chat=chat_skill';
const BUS = '/home/tom/projects/bus';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/skills**', (route) =>
    route.fulfill({ json: { skills: ['plant'], paths: {}, descriptions: {}, frontmatter: {} } }),
  );
});

test('typing @ finds a file, and Enter makes it a chip the size of its text', async ({ page }) => {
  await page.goto(CHAT);
  const input = page.getByTestId('composer-input');
  await input.click();
  await input.pressSequentially('fix @stop');
  const rows = page.getByTestId('composer-file-option');
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toHaveClass(/active/);
  await expect(rows.first().locator('mark')).toHaveText('stop');

  await input.press('ArrowDown');
  await input.press('Enter');
  await expect(page.getByTestId('composer-file-menu')).toHaveCount(0);
  await expect(input).toHaveValue(/^fix @"src\/.*" $/);
  await expect(page.getByTestId('composer-file-chip')).toBeVisible();
  const quote = page.locator('.composer-chip-quote').first();
  await expect(quote).toHaveCSS('color', 'rgba(0, 0, 0, 0)');

  await input.press('Backspace');
  await expect(input).toHaveValue('fix ');
});

test('says when nothing matches, and Escape closes the menu', async ({ page }) => {
  await page.goto(CHAT);
  const input = page.getByTestId('composer-input');
  await input.click();
  await input.pressSequentially('see @zzz');
  await expect(page.getByTestId('composer-file-empty')).toHaveText('No matching file');
  await input.press('Escape');
  await expect(page.getByTestId('composer-file-menu')).toHaveCount(0);
  await expect(input).toHaveValue('see @zzz');
});

test('a chip opens its file, which @ then lists as recent', async ({ page }) => {
  await fakeHost(page, { [`${BUS}/README.md`]: '# Bus times\n' });
  await page.goto(CHAT);
  const input = page.getByTestId('composer-input');
  await input.click();
  await input.pressSequentially('read @READ');
  await page.getByTestId('composer-file-option').click();
  await page.getByTestId('composer-file-chip').click();
  await expect(page.locator('.cm-content')).toContainText('Bus times');

  await page.getByRole('tab', { name: 'skill-call-fixture' }).click();
  await input.fill('');
  await input.pressSequentially('@');
  await expect(page.getByTestId('composer-file-option')).toHaveAttribute('data-path', 'README.md');
});
