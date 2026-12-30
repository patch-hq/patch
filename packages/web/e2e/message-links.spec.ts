import { expect, test } from '@playwright/test';

// spec/14 § Message links
test('a web link in a message has an icon that opens it in the browser', async ({
  page,
  context,
}) => {
  await context.route('https://example.com/**', (route) => route.fulfill({ body: 'mildew' }));
  await page.goto('/app/dev-harness.html?chat=chat_links');
  const icons = page.getByRole('link', { name: 'Open in browser' });
  await expect(icons).toHaveCount(2);

  const popup = page.waitForEvent('popup');
  await icons.nth(1).click();
  expect((await popup).url()).toBe('https://example.com/mildew');
});
