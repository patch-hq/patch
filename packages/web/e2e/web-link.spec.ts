import { test, expect, type Page } from '@playwright/test';
import { groups, tabs } from './support/layout';

// spec/14 § Links and web tabs — a plain click on an external link opens a web tab in the
// group it was clicked in on desktop, and a new browser tab on the web surface.

const HARNESS = '/app/dev-harness.html?chat=thread_manager';
const URL_A = 'https://example.com/a';

/** An external link inside the first group, where a message's link would be. */
async function addLink(page: Page, href: string, id: string): Promise<void> {
  await page.evaluate(
    ([h, i]) => {
      const a = document.createElement('a');
      a.href = h!;
      a.id = i!;
      a.textContent = 'external';
      document.querySelector('.group-view')!.prepend(a);
    },
    [href, id],
  );
}

test.describe('desktop shell', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as { patch: unknown }).patch = { webTabs: true };
    });
    await page.goto(HARNESS);
    await expect(groups(page)).toHaveCount(1);
  });

  test('a plain click opens a web tab in the clicked group, and the same link focuses it', async ({
    page,
    context,
  }) => {
    await addLink(page, URL_A, 'ext');
    const before = await tabs(page).count();
    await page.locator('#ext').click();
    await expect(tabs(page)).toHaveCount(before + 1);
    await expect(page.locator('.tab-row-focused .pane-tab.active')).toContainText('example.com');
    await expect(page.getByTestId('web-pane-address')).toContainText(URL_A);

    await page.locator('.tab-row-focused .pane-tab').first().click();
    await page.locator('#ext').click();
    await expect(tabs(page)).toHaveCount(before + 1);
    await expect(page.getByTestId('web-pane')).toBeVisible();
    expect(context.pages()).toHaveLength(1);
  });

  test('a shift-click leaves the link to the browser: no web tab', async ({ page }) => {
    await addLink(page, URL_A, 'ext');
    const before = await tabs(page).count();
    await page.locator('#ext').click({ modifiers: ['Shift'] });
    await page.waitForTimeout(300);
    await expect(tabs(page)).toHaveCount(before);
  });
});

test.describe('web surface', () => {
  test('a plain click opens the real browser in a new tab and leaves Patch as it was', async ({
    page,
    context,
  }) => {
    await context.route('https://example.com/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<p>external</p>' }),
    );
    await page.goto(HARNESS);
    await addLink(page, URL_A, 'ext');
    const before = await tabs(page).count();
    const popup = page.waitForEvent('popup');
    await page.locator('#ext').click();
    expect((await popup).url()).toBe(URL_A);
    await expect(tabs(page)).toHaveCount(before);
    expect(page.url()).toContain('dev-harness');
  });
});
