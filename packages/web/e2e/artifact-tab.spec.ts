import { test, expect, type Page } from '@playwright/test';
import { groups, tabNamed, tabs } from './support/layout';

// spec/14 § Artifacts — an artifact opens as a tab in the chat's own group
// (a link in content is Open in new tab). Its slim address row has reload, the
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

test('share: off by default; on shows a link anyone can open, off takes it away', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  let shared: string | null = null;
  const calls: string[] = [];
  await page.route('**/api/chats/chat_artifact/artifact/art001/share', (route) => {
    const method = route.request().method();
    calls.push(method);
    if (method === 'PUT') shared = '/api/chats/chat_artifact/artifact/art001?share=abc';
    if (method === 'DELETE') shared = null;
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ url: shared }),
    });
  });
  await page.setViewportSize({ width: 1300, height: 800 });
  await page.goto(HARNESS);
  await page.getByTestId('artifact-card').click();

  await page.getByTestId('artifact-pane-share').click();
  const toggle = page.getByTestId('artifact-share-toggle');
  await expect(toggle).not.toBeChecked();
  await expect(page.getByTestId('artifact-share-url')).toHaveCount(0);

  await toggle.click({ force: true });
  await expect(toggle).toBeChecked();
  const url = page.getByTestId('artifact-share-url');
  await expect(url).toHaveValue(/\/api\/chats\/chat_artifact\/artifact\/art001\?share=abc$/);
  await expect(page.getByTestId('artifact-pane-share')).toHaveClass(/shared/);
  await page.getByTestId('artifact-share-copy').click();
  await expect(page.getByTestId('artifact-share-copy')).toHaveText('Copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/\?share=abc$/);

  await toggle.click({ force: true });
  await expect(toggle).not.toBeChecked();
  await expect(page.getByTestId('artifact-share-url')).toHaveCount(0);
  await expect(page.getByTestId('artifact-pane-share')).not.toHaveClass(/shared/);
  expect(calls).toEqual(['GET', 'PUT', 'DELETE']);

  await page.mouse.click(5, 790);
  await expect(page.getByTestId('artifact-share-menu')).toHaveCount(0);
});

test('open in browser opens the page with the link that can save its state', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1300, height: 800 });
  await page.goto(HARNESS);
  await page.getByTestId('artifact-card').click();
  const popup = context.waitForEvent('page');
  await page.getByTestId('artifact-pane-external').click();
  const opened = await popup;
  await opened.waitForURL(/artifact\/art001/);
  expect(new URL(opened.url()).pathname).toBe('/api/chats/chat_artifact/artifact/art001');
  expect(new URL(opened.url()).search).toBe('?link=harness-write');
});

const ASK_FIRST = { error: 'ask_first', why: 'changed', version: 'v1' };

test('what an agent’s page sends goes by itself, under one quiet line', async ({ page }, info) => {
  await page.route(PAGE_URL, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<h1>Dinner</h1><script>for(const n of [1,2])parent.postMessage({type:'patch:artifact-action',id:'x'+n,text:'Step done {"step":'+n+'}\\nPage state: {"done":'+n+'}'},'*')</script>`,
    }),
  );
  const sent: unknown[] = [];
  await page.route('**/api/chats/chat_artifact/artifact/art001/auto', (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 204 });
  });
  await page.setViewportSize({ width: 1300, height: 800 });
  await page.goto(HARNESS);
  await page.getByTestId('artifact-card').click();
  const line = page.getByTestId('page-sends');
  await expect(line).toHaveText('2 changes waiting');
  await expect(line).toHaveText('2 changes sent');
  await page.screenshot({ path: info.outputPath('sent.png') });
  const text = 'Step done {"step":1}\nStep done {"step":2}\nPage state: {"done":2}';
  expect(sent).toEqual([{ id: 'x2', text }]);
  await line.getByRole('button', { name: '2 changes sent' }).click();
  await expect(page.getByTestId('page-sends-text')).toContainText('Page state: {"done":2}');
  await page.screenshot({ path: info.outputPath('sent-open.png') });
});

test('what the page asks to send goes only when Send is pressed outside the frame', async ({
  page,
}, info) => {
  const text = 'Step done {"step":"peel"}';
  await page.route(PAGE_URL, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<script>addEventListener('message',(e)=>{if(e.data.ok)document.title=said.textContent='Sent'});
        parent.postMessage({type:'patch:artifact-action',id:'x1',at:'2026-01-01T10:00:00+00:00',text:${JSON.stringify(text)}},'*')</script><p id="said">Waiting</p>`,
    }),
  );
  const sent: unknown[] = [];
  await page.route('**/api/chats/chat_artifact/artifact/art001/auto', (route) =>
    route.fulfill({ status: 403, json: ASK_FIRST }),
  );
  await page.route('**/api/chats/chat_artifact/artifact/art001/action', (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 204 });
  });
  await page.setViewportSize({ width: 1300, height: 800 });
  await page.goto(HARNESS);
  await page.getByTestId('artifact-card').click();
  await expect(page.getByTestId('page-ask-text')).toHaveText(`Changed outside Patch${text}`);
  const send = page.getByTestId('page-ask').getByRole('button', { name: 'Send', exact: true });
  await expect(send).toBeEnabled();
  await page.screenshot({ path: info.outputPath('ask.png') });
  expect(sent).toEqual([]);
  await send.click();
  await expect(page.getByTestId('page-ask')).toHaveCount(0);
  expect(sent).toEqual([{ id: 'x1', text }]);
  await expect(
    page.frameLocator('[data-testid="artifact-pane-frame"]').locator('#said'),
  ).toHaveText('Sent');
});

test.describe('kept loaded', () => {
  const TALL = `<p id="p">hello artifact</p><input id="typed"><div style="height:4000px"></div>`;
  const first = (page: Page) => page.locator('.tab-row-focused .pane-tab').first();
  const frame = (page: Page) => page.frameLocator('[data-testid="artifact-pane-frame"]');

  let loads = 0;
  test.beforeEach(async ({ page }) => {
    loads = 0;
    await page.route(PAGE_URL, (route) => {
      loads++;
      return route.fulfill({ contentType: 'text/html', body: TALL });
    });
    await page.setViewportSize({ width: 1300, height: 800 });
    await page.goto(HARNESS);
    await page.getByTestId('artifact-card').click();
    await frame(page).locator('#typed').fill('half a thought');
    await frame(page)
      .locator('body')
      .evaluate(() => scrollTo(0, 900));
  });

  const asItWasLeft = async (page: Page): Promise<void> => {
    await expect(page.getByTestId('artifact-pane-frame')).toBeVisible();
    await expect(frame(page).locator('#typed')).toHaveValue('half a thought');
    expect(
      await frame(page)
        .locator('body')
        .evaluate(() => scrollY),
    ).toBe(900);
    expect(loads).toBe(1);
  };

  test('back and forth between the chat and its artifact', async ({ page }) => {
    for (let i = 0; i < 3; i++) {
      await first(page).click();
      await expect(page.getByTestId('artifact-card')).toBeVisible();
      await expect(page.getByTestId('artifact-pane')).toBeHidden();
      await page.getByTestId('artifact-card').click();
      await asItWasLeft(page);
    }
  });

  test('away to another chat and Back', async ({ page }) => {
    await page.getByTestId('chat-row-chat_artifact_kinds').click();
    await expect(page.getByTestId('artifact-pane')).toBeHidden();
    await page.getByTestId('nav-back').click();
    await asItWasLeft(page);
  });

  test('moved to a group of its own', async ({ page }) => {
    await tabNamed(page, 'Bus times').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Move to new group' }).click();
    await expect(groups(page)).toHaveCount(2);
    await asItWasLeft(page);
  });

  test('a closed tab is gone', async ({ page }) => {
    await page.locator('.tab-row-focused .pane-tab.active .pane-tab-close').click();
    await expect(tabs(page)).toHaveCount(1);
    await expect(page.getByTestId('artifact-pane')).toHaveCount(0);
  });
});
