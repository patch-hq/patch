import { test, expect } from '@playwright/test';
import { stubSettingsApi } from './settingsHarness.js';

// Settings → Report a problem (spec/21), in a real browser: tick a log, preview
// it, open the pre-filled issue on GitHub and get the zip to drag in.

const INFO = {
  repo: 'example/patch',
  reporter: 'Browser',
  developerLogging: true,
  versions: [
    { label: 'Server', version: '1.1.10', nativeVersion: null },
    { label: 'Host', version: '1.1.10', nativeVersion: null },
    { label: 'Android phone', version: '1.1.10', nativeVersion: '1.1.7' },
  ],
  sources: [
    {
      id: 'device:p1',
      kind: 'device',
      label: 'Developer log · Android phone',
      name: 'Pixel 10',
      file: 'android-phone.log',
      current: false,
    },
    {
      id: 'host:h1',
      kind: 'host',
      label: 'Host log · Host',
      name: 'studio',
      file: 'host.log',
      current: false,
    },
  ],
};

test('report a problem: tick, preview, open on GitHub with the zip', async ({ page, context }) => {
  await stubSettingsApi(page, {});
  await page.route('**/api/problem-report', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(INFO) }),
  );
  const asked: unknown[] = [];
  await page.route('**/api/problem-report/log', async (r) => {
    const body = r.request().postDataJSON() as { source: string };
    asked.push(body);
    const file = body.source === 'host:h1' ? 'host.log' : 'android-phone.log';
    const content = `{"time":1797507863339,"msg":"call ended: link lost","callId":"id-3fa9c1d2"}\n`;
    await r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        source: body.source,
        file,
        content,
        lines: 1,
        bytes: content.length,
        from: 1797507863339,
        to: 1797507863339,
        trimmed: false,
      }),
    });
  });
  await context.route('https://github.com/**', (r) =>
    r.fulfill({ status: 200, contentType: 'text/html', body: '<title>New issue</title>' }),
  );

  await page.goto('/app/dev-harness.html?route=/settings/report');
  await expect(page.getByTestId('report-tick-versions')).toBeChecked();
  expect(asked).toEqual([]);
  await page.getByTestId('report-title').fill('Call drops after a minute');
  await page.getByTestId('report-description').fill('Every call ends after about a minute.');
  await page.getByTestId('report-tick-android-phone.log').check();
  await page.getByTestId('report-tick-host.log').check();
  await expect(page.getByTestId('report-preview-host.log')).toBeVisible();
  if (process.env['PATCH_SHOT']) {
    await page.screenshot({ path: `${process.env['PATCH_SHOT']}/report-form.png`, fullPage: true });
  }

  await page.getByTestId('report-preview-android-phone.log').click();
  await expect(page.getByTestId('report-preview-text')).toContainText('call ended: link lost');
  if (process.env['PATCH_SHOT']) {
    await page.screenshot({ path: `${process.env['PATCH_SHOT']}/report-preview.png` });
  }
  await page.getByTestId('report-preview-done').click();

  const download = page.waitForEvent('download');
  const popup = context.waitForEvent('page');
  await page.getByTestId('report-open').click();
  const zip = await download;
  expect(zip.suggestedFilename()).toMatch(/^patch-report-\d{4}-\d{2}-\d{2}\.zip$/);
  const issue = new URL((await popup).url());
  expect(issue.origin + issue.pathname).toBe('https://github.com/example/patch/issues/new');
  expect(issue.searchParams.get('title')).toBe('Call drops after a minute');
  expect(issue.searchParams.get('body')).toContain('scrubbed: android-phone.log, host.log');
  await expect(page.getByTestId('report-opened')).toContainText('Drag patch-report-');
  if (process.env['PATCH_SHOT']) {
    await page.screenshot({ path: `${process.env['PATCH_SHOT']}/report-opened.png` });
  }
});
