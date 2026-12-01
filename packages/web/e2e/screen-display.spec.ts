import { test, expect, type Page, type WebSocketRoute } from '@playwright/test';

// spec/16 § Screens — Patch's display page, in a real browser. The control
// socket is played by the test (the real server is covered by the server's own
// tests); what is checked here is what the page draws from the frames it is
// given, and what it sends back.

const PAGE = '/app/screen.html';
const b64 = (o: object): string => Buffer.from(JSON.stringify(o)).toString('base64url');
const TOKEN = `h.${b64({ surface_id: 'scr1', surface_kind: 'screen' })}.s`;

interface Socket {
  ws: WebSocketRoute;
  sent: Array<Record<string, unknown>>;
  screen(pages: object[], focus: string | null, cards?: object[]): void;
  timers(timers: object[]): void;
}

async function open(page: Page): Promise<Socket> {
  const socket = {} as Socket;
  socket.sent = [];
  await page.addInitScript((t) => localStorage.setItem('patch.screen.token.v1', t), TOKEN);
  await page.routeWebSocket('**/device/control', (ws) => {
    socket.ws = ws;
    ws.onMessage((m) => socket.sent.push(JSON.parse(String(m))));
  });
  await page.goto(PAGE);
  await expect.poll(() => socket.sent.find((f) => f.type === 'hello')).toBeTruthy();
  socket.screen = (pages, focus, cards = []) =>
    socket.ws.send(JSON.stringify({ type: 'screen', pages, focus, cards }));
  socket.timers = (timers) =>
    socket.ws.send(JSON.stringify({ type: 'timers', serverNow: Date.now(), timers }));
  return socket;
}

const pageOf = (id: string, title: string, html: string, fullscreen = false): object => ({
  id,
  title,
  html,
  fullscreen,
});
const timerOf = (id: string, label: string, over: object = {}): object => ({
  id,
  label,
  kind: 'timer',
  endsAt: Date.now() + 384_000,
  totalMs: 600_000,
  state: 'running',
  own: false,
  ...over,
});

test('says hello as the screen it was set up as, and shows the clock when nothing is showing', async ({
  page,
}) => {
  const s = await open(page);
  expect(s.sent.find((f) => f.type === 'hello')).toMatchObject({
    deviceId: 'scr1',
    muted: false,
  });
  s.screen([], null);
  await expect(page.locator('.idle .time')).toHaveText(/^\d\d:\d\d$/);
  await expect(page.locator('.idle .day')).toBeVisible();
  await expect(page.locator('.tabs')).toBeHidden();
});

test('the idle clock fits a portrait tablet', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 1285 });
  const s = await open(page);
  s.screen([], null);
  const box = await page.locator('.idle .time').boundingBox();
  const width = await page.locator('.idle .time').evaluate((el) => el.scrollWidth);
  expect(box).not.toBeNull();
  expect(width).toBeLessThanOrEqual(800);
});

test('a lone timer fills the screen; its buttons act on it', async ({ page }) => {
  const s = await open(page);
  s.screen([], null);
  s.timers([timerOf('t1', 'Pasta')]);
  await expect(page.locator('.wrap .label')).toHaveText('Pasta');
  await expect(page.locator('.ring .num')).toHaveText(/^6:2\d$/);
  const requests: unknown[] = [];
  await page.route('**/api/timers', (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true, message: 'ok' } });
  });
  await page.getByRole('button', { name: '+1 min' }).click();
  await page.getByRole('button', { name: 'Pause' }).click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests).toEqual([
    { action: 'update', timer: 't1', addSeconds: 60 },
    { action: 'update', timer: 't1', paused: true },
  ]);
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect
    .poll(() => s.sent.find((f) => f.type === 'timer_stopped'))
    .toEqual({ type: 'timer_stopped', timerId: 't1' });
});

test('a page fills the box under its tab, with each timer a bubble over it; the tab closes the page', async ({
  page,
}) => {
  const s = await open(page);
  s.screen(
    [
      pageOf('a', 'Carbonara', '<h1 id="h">Carbonara</h1>'),
      pageOf('b', 'Gravity', '<h1>Gravity</h1>'),
    ],
    'a',
  );
  s.timers([timerOf('t1', 'Pasta'), timerOf('t2', 'Oven')]);
  await expect(page.locator('.tab')).toHaveCount(2);
  await expect(page.locator('.tab.on')).toContainText('Carbonara');
  await expect(page.frameLocator('iframe').first().locator('#h')).toHaveText('Carbonara');
  await expect(page.locator('.bubble')).toHaveCount(2);

  // Choosing another tab shows that page; the front page is only re-chosen when the server moves it.
  await page.locator('.tab', { hasText: 'Gravity' }).click();
  await expect(page.locator('.tab.on')).toContainText('Gravity');
  await expect(page.locator('iframe').nth(0)).toBeHidden();
  await expect(page.locator('iframe').nth(1)).toBeVisible();

  await page.locator('.tab', { hasText: 'Gravity' }).getByRole('button', { name: '×' }).click();
  await expect
    .poll(() => s.sent.find((f) => f.type === 'screen_dismissed'))
    .toEqual({ type: 'screen_dismissed', pageId: 'b' });
});

test('a page runs its own script in a sandbox that cannot reach the display', async ({ page }) => {
  const s = await open(page);
  s.screen(
    [
      pageOf(
        'a',
        'Scale',
        `<button id="go" onclick="document.getElementById('n').textContent=800">8</button><p id="n">400</p>
         <p id="peek"></p><script>try{document.getElementById('peek').textContent=parent.document.title}catch(e){document.getElementById('peek').textContent='blocked'}</script>`,
      ),
    ],
    'a',
  );
  const frame = page.frameLocator('iframe');
  await frame.locator('#go').click();
  await expect(frame.locator('#n')).toHaveText('800');
  await expect(frame.locator('#peek')).toHaveText('blocked');
});

test('a page that updates keeps its place; a new front page from the server brings it forward', async ({
  page,
}) => {
  const s = await open(page);
  s.screen([pageOf('a', 'A', '<p id="x">one</p>'), pageOf('b', 'B', '<p>b</p>')], 'a');
  await page.locator('.tab', { hasText: 'B' }).click();
  s.screen([pageOf('a', 'A', '<p id="x">two</p>'), pageOf('b', 'B', '<p>b</p>')], 'a');
  await expect(page.frameLocator('iframe').first().locator('#x')).toHaveText('two');
  await expect(page.locator('.tab.on')).toContainText('B');
  s.screen(
    [pageOf('a', 'A', '<p>a</p>'), pageOf('b', 'B', '<p>b</p>'), pageOf('c', 'C', '<p>c</p>')],
    'c',
  );
  await expect(page.locator('.tab.on')).toContainText('C');
});

test('a full-screen page has no tabs or frame, and a small close button', async ({ page }) => {
  const s = await open(page);
  s.screen([pageOf('a', 'Poster', '<p>poster</p>', true)], 'a');
  await expect(page.locator('.tabs')).toBeHidden();
  await expect(page.locator('.stage.full')).toBeVisible();
  await page.locator('.dismiss-full').click();
  await expect
    .poll(() => s.sent.find((f) => f.type === 'screen_dismissed'))
    .toEqual({ type: 'screen_dismissed', pageId: 'a' });
});

test('a bubble can be dragged anywhere, even across a page', async ({ page }) => {
  const s = await open(page);
  s.screen([pageOf('a', 'A', '<p>page</p>')], 'a');
  s.timers([timerOf('t1', 'Pasta')]);
  const bubble = page.locator('.bubble');
  const from = (await bubble.boundingBox())!;
  await page.mouse.move(from.x + 40, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 40 - 400, from.y + from.height / 2 - 300, { steps: 8 });
  await page.mouse.up();
  const to = (await bubble.boundingBox())!;
  expect(Math.round(to.x - from.x)).toBe(-400);
  expect(Math.round(to.y - from.y)).toBe(-300);
  await expect(page.locator('.drag-shield')).toHaveCount(0);
});

test('a ringing timer takes the screen with Stop and +2 min; stopping it returns to what was showing', async ({
  page,
}) => {
  const s = await open(page);
  s.screen([pageOf('a', 'A', '<p>page</p>')], 'a');
  s.timers([timerOf('t1', 'Eggs', { state: 'ringing', endsAt: Date.now() - 1000 })]);
  await expect(page.locator('.alarm')).toBeVisible();
  await expect(page.locator('.alarm .what')).toHaveText('Eggs');
  const requests: unknown[] = [];
  await page.route('**/api/timers', (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true, message: 'ok' } });
  });
  await page.getByRole('button', { name: '+2 min' }).click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests).toEqual([
    { action: 'cancel', timer: 't1' },
    { action: 'set', seconds: 120, label: 'Eggs' },
  ]);
  s.timers([]);
  await expect(page.locator('.alarm')).toBeHidden();
  await expect(page.locator('.tab.on')).toContainText('A');
});

test('a screen that is open somewhere else says so and stays closed', async ({ page }) => {
  const s = await open(page);
  s.ws.close({ code: 4409, reason: 'replaced' });
  await expect(page.locator('.setup')).toHaveText('This screen is open somewhere else.');
});

test('a page opened with no token says it is not set up', async ({ browser }) => {
  const context = await browser.newContext();
  const blank = await context.newPage();
  await blank.goto(PAGE);
  await expect(blank.locator('.setup')).toHaveText(/not set up/);
  await context.close();
});

test('a refused token clears itself and says the screen is not set up', async ({ page }) => {
  const s = await open(page);
  s.ws.close({ code: 4401, reason: 'unauthorised' });
  await expect(page.locator('.setup')).toContainText('not set up');
  expect(await page.evaluate(() => localStorage.getItem('patch.screen.token.v1'))).toBeNull();
});

test('a token in the address is kept and removed from it', async ({ page }) => {
  await page.routeWebSocket('**/device/control', () => undefined);
  await page.goto(`${PAGE}#token=${encodeURIComponent(TOKEN)}`);
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('patch.screen.token.v1')))
    .toBe(TOKEN);
  expect(new URL(page.url()).hash).toBe('');
});

test('glance cards sit under the idle clock, show in a strip under a page, and a tap dismisses one', async ({
  page,
}) => {
  const s = await open(page);
  const cards = [
    { id: 'c1', text: 'Bins out tonight', detail: 'Green bin too' },
    { id: 'c2', text: 'Post the form' },
  ];
  s.screen([], null, cards);
  await expect(page.locator('.idle .card')).toHaveCount(2);
  await expect(page.locator('.idle .card').first()).toContainText('Bins out tonight');
  await expect(page.locator('.idle .card .detail')).toHaveText('Green bin too');
  await expect(page.locator('.strip')).toBeHidden();

  await page.locator('.idle .card', { hasText: 'Post the form' }).click();
  await expect
    .poll(() => s.sent.find((f) => f.type === 'card_dismissed'))
    .toEqual({ type: 'card_dismissed', cardId: 'c2' });
  // The card stays until the server says it is gone: the page never decides that itself.
  await expect(page.locator('.idle .card')).toHaveCount(2);
  s.screen([], null, cards.slice(0, 1));
  await expect(page.locator('.idle .card')).toHaveCount(1);

  // With a page showing, the same cards are a strip; a full-screen page has none.
  s.screen([pageOf('a', 'Carbonara', '<h1>Hi</h1>')], 'a', cards.slice(0, 1));
  await expect(page.locator('.strip .card')).toHaveCount(1);
  await expect(page.locator('.idle')).toBeHidden();
  s.screen([pageOf('a', 'Carbonara', '<h1>Hi</h1>', true)], 'a', cards.slice(0, 1));
  await expect(page.locator('.strip')).toBeHidden();

  // Gone from the server: gone from the page, and the clock stays clean.
  s.screen([], null, []);
  await expect(page.locator('.idle .card')).toHaveCount(0);
  await expect(page.locator('.idle .cards')).toBeHidden();
});

test('inside the TV app the page opens no socket: the app hands it frames and takes its own', async ({
  page,
}) => {
  const sockets: string[] = [];
  page.on('websocket', (ws) => ws.url().includes('/device/control') && sockets.push(ws.url()));
  await page.addInitScript((t) => {
    const w = window as unknown as { PatchTv: object; sentToApp: string[] };
    w.sentToApp = [];
    w.PatchTv = { send: (j: string) => w.sentToApp.push(j), token: () => t };
  }, TOKEN);
  await page.goto(PAGE);
  await page.evaluate(
    (f) => (window as unknown as { patchFrame: (j: string) => void }).patchFrame(f),
    JSON.stringify({
      type: 'screen',
      pages: [pageOf('p1', 'Note', '<h1>Dinner</h1>')],
      focus: 'p1',
      cards: [],
    }),
  );
  await expect(page.locator('.tab.on')).toContainText('Note');
  await page.locator('.tab', { hasText: 'Note' }).getByRole('button', { name: '×' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { sentToApp: string[] }).sentToApp))
    .toEqual([JSON.stringify({ type: 'screen_dismissed', pageId: 'p1' })]);
  expect(sockets).toEqual([]);
});
