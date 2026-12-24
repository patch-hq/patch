import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';

// spec/14 § Artifacts — The library: every artifact with its picture, and the templates kept from them.

const HARNESS = '/app/dev-harness.html';
const THUMB = readFileSync(new URL('../../../design/artifact-templates/meal.png', import.meta.url));
const art = (n: number, title: string, over: object = {}) => ({
  chatId: 'chat_bus',
  chatName: 'Kitchen',
  artifactId: `a${n}`,
  title,
  path: `${title}.html`,
  updatedAt: Date.now() - n * 3_600_000,
  url: `/api/chats/chat_bus/artifact/a${n}`,
  thumbUrl: `/api/chats/chat_bus/artifact/a${n}/thumb?r=1`,
  ...over,
});
const tpl = (id: string, name: string, used: number) => ({
  templateId: id,
  name,
  chatId: 'chat_bus',
  hostId: 'h1',
  folder: '/work/kitchen',
  createdAt: 1,
  updatedAt: 1,
  used,
  url: `/api/chats/_templates/artifact/${id}`,
  thumbUrl: `/api/chats/_templates/artifact/${id}/thumb?r=1`,
});

async function library(page: Page) {
  const seen = { saved: [] as unknown[], archived: [] as unknown[], spawned: [] as unknown[] };
  let artifacts = [
    art(1, 'Sunday roast', { templateId: 't1' }),
    art(2, 'Lisbon, 4 days'),
    art(3, 'A very long artifact name that cannot fit on one line of its tile'),
    ...Array.from({ length: 80 }, (_, i) => art(i + 4, `Page ${i}`)),
  ];
  let templates = [tpl('t1', 'Meal', 1), tpl('t2', 'Trip', 0)];
  await page.route('**/thumb?*', (r) => r.fulfill({ contentType: 'image/png', body: THUMB }));
  await page.route(/\/api\/artifacts(\?|$)/, (r) => {
    const u = new URL(r.request().url()).searchParams;
    const hits = artifacts.filter(
      (a) =>
        a.title.toLowerCase().includes((u.get('q') ?? '').toLowerCase()) &&
        (u.get('templateId') === null ||
          (a as { templateId?: string }).templateId === u.get('templateId')),
    );
    return r.fulfill({
      json: { total: hits.length, artifacts: hits.slice(0, Number(u.get('limit') ?? 60)) },
    });
  });
  await page.route('**/api/artifact-templates', (r) => {
    if (r.request().method() === 'POST') {
      seen.saved.push(r.request().postDataJSON());
      templates = [...templates, tpl('t3', 'Lisbon, 4 days', 1)];
      return r.fulfill({ json: { templateId: 't3', name: 'Lisbon, 4 days' } });
    }
    return r.fulfill({ json: { templates } });
  });
  await page.route('**/api/artifact-templates/*', (r) => {
    templates = templates.filter((t) => !r.request().url().endsWith(t.templateId));
    return r.fulfill({ json: { ok: true } });
  });
  await page.route('**/api/chats/*/artifacts/archive', (r) => {
    const body = r.request().postDataJSON() as { artifactIds: string[] };
    seen.archived.push(body);
    artifacts = artifacts.filter((a) => !body.artifactIds.includes(a.artifactId));
    return r.fulfill({ json: { ok: true } });
  });
  await page.route(/\/api\/chats(\/spawn)?$/, (r) => {
    if (r.request().method() !== 'POST') return r.fallback();
    seen.spawned.push(r.request().postDataJSON());
    return r.fulfill({ json: { chatId: 'x', ok: true } });
  });
  await page.setViewportSize({ width: 1300, height: 820 });
  await page.goto(HARNESS);
  await page.getByTestId('nav-artifacts').click();
  await expect(page.getByTestId('artifact-tile-a1')).toBeVisible();
  return seen;
}
const more = async (page: Page, tile: string, item: string) => {
  await page.getByTestId(tile).hover();
  await page
    .getByTestId(tile)
    .getByRole('button', { name: /^More for/ })
    .click();
  await page.getByTestId('library-menu').getByRole('menuitem', { name: item }).click();
};

test('lists, searches, archives, and loads more on the way down', async ({ page }) => {
  const seen = await library(page);
  await expect(page.locator('.library-tile')).toHaveCount(60);
  await page.screenshot({ path: 'test-results/library-artifacts.png' });
  await page.locator('.library-end').scrollIntoViewIfNeeded();
  await expect(page.locator('.library-tile')).toHaveCount(83);
  await page.getByTestId('artifacts-search').fill('lisbon');
  await expect(page.locator('.library-tile')).toHaveCount(1);
  await more(page, 'artifact-tile-a2', 'Archive');
  await expect(page.getByTestId('artifacts-empty')).toHaveText('No artifacts match.');
  expect(seen.archived).toEqual([{ artifactIds: ['a2'], archived: true }]);
});

test('saving an artifact as a template shows it among the templates', async ({ page }) => {
  const seen = await library(page);
  await more(page, 'artifact-tile-a2', 'Save as template');
  await expect(page.getByTestId('template-tile-t3')).toBeVisible();
  expect(seen.saved).toEqual([{ chatId: 'chat_bus', artifactId: 'a2' }]);
  await page.screenshot({ path: 'test-results/library-templates.png' });
});

test('a template opens in a chat, and deleting it leaves what was made from it', async ({
  page,
}) => {
  const seen = await library(page);
  await page.getByRole('radio', { name: 'Templates' }).click();
  await page.getByTestId('template-tile-t1').getByRole('button').first().click();
  await expect(page.getByTestId('template-made')).toContainText('Sunday roast');
  await expect(page.locator('.tab-row-focused .pane-tab.active')).toContainText('Meal');
  await page.screenshot({ path: 'test-results/library-template.png' });
  await page.setViewportSize({ width: 420, height: 820 });
  const over = await page.evaluate(() => {
    const r = document.querySelector('[data-testid=template-route]')!;
    return r.scrollWidth - r.clientWidth;
  });
  expect(over).toBe(0);
  await page.screenshot({ path: 'test-results/library-template-narrow.png' });
  await page.setViewportSize({ width: 1300, height: 820 });

  await page.getByRole('button', { name: 'Delete template' }).click();
  await expect(page.getByRole('dialog')).toContainText('The artifact made from it stays.');
  await page.screenshot({ path: 'test-results/library-delete.png' });
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByTestId('template-tile-t2')).toBeVisible();
  await expect(page.getByTestId('template-tile-t1')).toHaveCount(0);

  await more(page, 'template-tile-t2', 'Open in chat');
  await expect.poll(() => seen.spawned.length).toBe(1);
  expect(seen.spawned[0]).toMatchObject({
    hostId: 'h1',
    folder: '/work/kitchen',
    name: 'Trip template',
  });
  expect((seen.spawned[0] as { prompt: string }).prompt).toContain('templateId t2');
});
