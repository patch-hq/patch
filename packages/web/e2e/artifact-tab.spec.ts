import { test, expect } from '@playwright/test';
import { groups, tabs } from './support/layout';

// spec/14 § Artifacts — an artifact opens as a tab in the chat's own group
// (a link in content is Add to this group). Its slim address row has reload, the
// title and file, and open-in-browser; back and forward are the top bar's.

const HARNESS = '/app/dev-harness.html?chat=chat_artifact';
const PAGE_URL = '**/api/chats/chat_artifact/artifact/art001*';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/chats/chat_artifact/artifacts/art001', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        artifactId: 'art001',
        title: 'Bus times',
        path: 'out/buses.html',
        url: '/api/chats/chat_artifact/artifact/art001?sig=s',
      }),
    }),
  );
  await page.route(PAGE_URL, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<p id="p">hello artifact</p>' }),
  );
});

test('a card click opens the artifact as a tab of the chat; no new browser tab', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1300, height: 800 });
  await page.goto(HARNESS);
  await page.getByTestId('artifact-card').click();

  await expect(groups(page)).toHaveCount(1);
  await expect(tabs(page)).toHaveCount(2);
  await expect(page.locator('.tab-row-focused .pane-tab.active')).toContainText('Bus times');
  await expect(page.getByTestId('artifact-pane-address')).toContainText('out/buses.html');
  await expect(page.getByTestId('artifact-pane-reload')).toBeVisible();
  await expect(page.getByTestId('artifact-pane-external')).toBeVisible();
  await expect(page.getByTestId('artifact-pane-back')).toHaveCount(0);
  await expect(page.frameLocator('[data-testid="artifact-pane-frame"]').locator('#p')).toHaveText(
    'hello artifact',
  );
  expect(context.pages()).toHaveLength(1);
  await expect(page.getByTestId('artifact-pane')).toHaveCount(1);
  await page.locator('.tab-row-focused .pane-tab').first().click();
  await expect(page.getByTestId('artifact-card')).toBeVisible();
});

test('reload fetches the page again', async ({ page }) => {
  await page.setViewportSize({ width: 1300, height: 800 });
  await page.goto(HARNESS);
  await page.getByTestId('artifact-card').click();
  await expect(page.getByTestId('artifact-pane-frame')).toBeVisible();
  const again = page.waitForRequest(/artifact\/art001/);
  await page.getByTestId('artifact-pane-reload').click();
  await again;
});

test('a second click on the card focuses the open artifact rather than opening another', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1300, height: 800 });
  await page.goto(HARNESS);
  await page.getByTestId('artifact-card').click();
  await expect(tabs(page)).toHaveCount(2);
  await page.locator('.tab-row-focused .pane-tab').first().click();
  await page.getByTestId('artifact-card').click();
  await expect(groups(page)).toHaveCount(1);
  await expect(tabs(page)).toHaveCount(2);
  await expect(page.getByTestId('artifact-pane')).toHaveCount(1);
});
