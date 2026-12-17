import { test, expect } from '@playwright/test';
import { tabs } from './support/layout';

// A chat.artifact card opens the tab its ref names; one that names none is a disabled button and
// the rest of the chat still renders.

const HARNESS = '/app/dev-harness.html?chat=chat_artifact_kinds';

test('a pad card and a view card render, and an unreadable card is disabled in place', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1300, height: 800 });
  await page.goto(HARNESS);

  await expect(page.getByTestId('pad-card')).toBeVisible();
  await expect(page.getByTestId('view-card')).toBeVisible();
  const broken = page.getByTestId('artifact-card');
  await expect(broken).toBeDisabled();
  await expect(broken).toContainText('Cannot open');

  await page.getByTestId('view-card-open').click();
  await expect(tabs(page)).toHaveCount(2);
  expect(errors).toEqual([]);
});
