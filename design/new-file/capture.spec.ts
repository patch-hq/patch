// Captures the real desktop Files surface as the base for this design. Copy into packages/web/e2e/, then:
//   PATCH_PW_PORT=5207 KIT_OUT=<this folder> npx playwright test e2e/capture.spec.ts --project=chromium
// and delete the copy afterwards.
import { test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fakeHost, HOME, PROJECT } from './support/hostFiles.js';

const out = process.env.KIT_OUT!;
test.use({ viewport: { width: 1280, height: 800 } });

async function save(page: Page, name: string): Promise<void> {
  fs.mkdirSync(`${out}/_src`, { recursive: true });
  fs.writeFileSync(`${out}/_src/${name}.html`, await page.evaluate(() => document.body.innerHTML));
  await page.screenshot({ path: `${out}/_src/${name}.png` });
}

test('capture files', async ({ page }) => {
  await fakeHost(page, {
    [`${PROJECT}/notes.md`]: '# Notes\n\nSow the beans.\n',
    [`${PROJECT}/README.md`]: '# Portfolio\n',
    [`${PROJECT}/src/main.ts`]: 'export const answer = 42;\n',
    [`${PROJECT}/docs/plan.md`]: 'plan\n',
    [`${HOME}/todo.txt`]: 'water the plants\n',
  });
  await page.goto('/app/dev-harness.html?chat=chat_link_file');
  await page.getByTestId('chat-tool-files').click();
  await page.getByTestId('file-row').filter({ hasText: 'notes.md' }).click();
  await page.locator('.cm-content').waitFor();
  await page.waitForTimeout(800);
  await save(page, 'files');
  const css = await page.evaluate(() =>
    [...document.styleSheets, ...document.adoptedStyleSheets]
      .map((s) => [...s.cssRules].map((r) => r.cssText).join('\n'))
      .join('\n'),
  );
  fs.writeFileSync(`${out}/_src/real.css`, css);
  const fonts = [...new Set([...css.matchAll(/url\("([^"]+-latin-(?!ext)[^"]+\.woff2)"\)/g)].map((m) => m[1]!))];
  fs.mkdirSync(`${out}/fonts`, { recursive: true });
  for (const font of fonts) {
    const res = await page.request.get(new URL(font, page.url()).href);
    fs.writeFileSync(`${out}/fonts/${path.basename(font)}`, await res.body());
  }
  await page.getByRole('button', { name: 'New tab' }).click();
  await page.getByRole('menu', { name: 'New tab' }).waitFor();
  await save(page, 'plus');
  await page.keyboard.press('Escape');
  await page.getByTestId('file-row').filter({ hasText: 'README.md' }).click({ button: 'right' });
  await page.getByText('New file', { exact: true }).click();
  await page.getByTestId('prompt-modal').waitFor();
  await save(page, 'prompt');
  await page.getByTestId('prompt-cancel').click();
  await page.keyboard.press('ControlOrMeta+p');
  await page.getByTestId('quick-open').waitFor();
  await page.waitForTimeout(300);
  await save(page, 'find');
});
