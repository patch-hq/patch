import { test, expect } from '@playwright/test';

// spec/14 § Main chat panel — Files read.
const HARNESS = '/app/dev-harness.html?chat=';

test.describe('files read', () => {
  test('a closed run shows its files; +N opens it to a preview per call', async ({ page }) => {
    await page.goto(`${HARNESS}chat_read_files`);
    const group = page.getByTestId('tool-group');
    const tiles = group.getByTestId('read-tile');
    await expect(tiles).toHaveCount(4);
    await expect(tiles.nth(2)).toContainText("import { Logo } from './Logo';");
    await expect(tiles.nth(3)).toHaveAttribute('data-kind', 'file');
    await expect(group.getByTestId('read-more')).toHaveText('+2');

    const strip = await group.getByTestId('read-strip').boundingBox();
    const last = await group.getByTestId('read-more').boundingBox();
    expect(last!.x + last!.width).toBeLessThanOrEqual(strip!.x + strip!.width);

    await group.getByTestId('read-more').click();
    await expect(group.getByTestId('read-more')).toHaveCount(0);
    await expect(group.getByTestId('tool-call')).toHaveCount(6);
    await expect(tiles).toHaveCount(6);
  });

  test('an image opens the viewer and steps through the images only', async ({ page }) => {
    await page.goto(`${HARNESS}chat_read_files`);
    await page.getByTestId('read-tile').first().click();
    await expect(page.getByTestId('lightbox-pos')).toHaveText('1 of 2');
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('lightbox-pos')).toHaveText('2 of 2');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('image-lightbox')).toHaveCount(0);
  });

  test('any other file opens as a tab', async ({ page }) => {
    await page.goto(`${HARNESS}chat_read_files`);
    await page.getByTestId('read-tile').nth(2).click();
    await expect(page.getByRole('tab', { name: /Header\.tsx/ })).toBeVisible();
  });

  test('a file still being read is an empty tile', async ({ page }) => {
    await page.goto(`${HARNESS}chat_reading`);
    const tiles = page.getByTestId('read-tile');
    await expect(tiles).toHaveCount(2);
    await expect(tiles.nth(1)).toHaveAttribute('data-kind', 'reading');
    await expect(tiles.nth(1)).toHaveText('phone.svg');
  });
});
