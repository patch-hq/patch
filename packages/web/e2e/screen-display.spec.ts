import { test, expect, type Page, type WebSocketRoute } from '@playwright/test';
import { liveShim } from '../../server/src/http/content-shim.js';
import { DEFAULT_SHARED_SETTINGS, WIRE_PROTOCOL_VERSION } from '@patch/wire';
import { APP_CSP, cspHeader, PAGE_FRAME_CSP } from '@patch/wire/app-csp';

// spec/16 § Screens — Patch's display page, in a real browser. The control
// socket is played by the test (the real server is covered by the server's own
// tests); what is checked here is what the page draws from the frames it is
// given, and what it sends back.

// A fake microphone, for dictating.
test.use({
  permissions: ['microphone'],
  launchOptions: {
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
});

const PAGE = '/app/screen.html';

// The harness's server sends no policy; a real one serves the display and its page frame under these.
test.beforeEach(async ({ context, request }) => {
  for (const [file, policy] of [
    ['screen.html', cspHeader(APP_CSP)],
    ['page-frame.html', PAGE_FRAME_CSP],
  ] as const) {
    const body = await (await request.get(`/app/${file}`)).body();
    const headers = { 'content-type': 'text/html', 'content-security-policy': policy };
    await context.route(`**/app/${file}`, (route) => route.fulfill({ headers, body }));
  }
});

const b64 = (o: object): string => Buffer.from(JSON.stringify(o)).toString('base64url');
const TOKEN = `h.${b64({ surface_id: 'scr1', surface_kind: 'screen' })}.s`;

/** What the played account holds: the chats it lists and each chat's messages. */
interface Account {
  chats: object[];
  /** A chat's messages, and the artifacts it published (a whole `chat.artifact` event). */
  messages: Record<
    string,
    Array<{ role: 'user' | 'assistant'; content: string } | { type: 'chat.artifact' }>
  >;
  /** Shared settings that differ from the defaults. */
  preferences?: object;
  /** What the screen sent over the account socket. */
  sent: Array<Record<string, unknown>>;
  /** Push a frame to the screen's account socket. */
  push(frame: object): void;
}

/** What the server says on every (re)connect; after a release it names the new build. */
const greeting = (webBundleHash?: string): object => ({
  type: 'auth.ok',
  accountId: 'a',
  surfaceId: 'scr1',
  hosts: [],
  protocol: WIRE_PROTOCOL_VERSION,
  webBundleHash,
});
const NEXT_BUILD = 'assets/index-NEXT.js';

/** How many times the page has loaded, from now on. */
function countLoads(page: Page): () => number {
  let loads = 0;
  page.on('load', () => (loads += 1));
  return () => loads;
}

const chatOf = (chatId: string, name: string, state: string, over: object = {}): object => ({
  chatId,
  name,
  preview: null,
  goal: null,
  reminder: null,
  pendingWake: null,
  todos: [],
  hostId: 'h1',
  folder: '/work',
  permissionMode: 'default',
  status: 'active',
  pinned: false,
  pinnedAt: null,
  disabled: false,
  lastUpdated: Date.now() - 360_000,
  lastActivityAt: Date.now() - 360_000,
  lastUserActivity: Date.now() - 360_000,
  jobId: null,
  backgroundTasks: null,
  runningAgents: null,
  hidden: false,
  chatStatus: { state, since: Date.now() - 360_000 },
  ...over,
});

/** Play the account the screen's data layer talks to: its socket and the few REST reads it makes. */
async function playAccount(page: Page, acct: Partial<Account> = {}): Promise<Account> {
  const account: Account = { chats: [], messages: {}, sent: [], push: () => undefined, ...acct };
  await page.route('**/api/chats/*/artifacts', (r) => r.fulfill({ json: { artifacts: [] } }));
  await page.routeWebSocket(/\/ws$/, (ws) => {
    account.push = (f) => ws.send(JSON.stringify(f));
    ws.onMessage((m) => {
      const f = JSON.parse(String(m)) as Record<string, unknown>;
      account.sent.push(f);
      if (f.type === 'hello') {
        ws.send(JSON.stringify(greeting()));
      }
      // The Manager's host answers a call command with the call's record, which is what
      // the screen then dials.
      if (f.type === 'call.command' && f.op === 'start') {
        ws.send(JSON.stringify({ type: 'call.ack', requestId: f.requestId }));
        ws.send(
          JSON.stringify({
            type: 'call.record',
            record: {
              callId: 'call-scr1',
              kind: f.kind ?? 'agent',
              chatId: f.chatId,
              state: 'connecting',
              surfaceId: 'scr1',
              surfaceKind: 'web',
              sessionId: null,
              startedAt: Date.now(),
              rev: 1,
            },
          }),
        );
      }
      if (f.type === 'chat.history_request') {
        const chatId = f.chatId as string;
        const entries = (account.messages[chatId] ?? []).map((m, seq) => ({
          type: 'chat.message',
          chatId,
          seq,
          ...m,
        }));
        ws.send(
          JSON.stringify({
            type: 'chat.history',
            requestId: f.requestId,
            chatId,
            entries,
            more: false,
            through: entries.length - 1,
            pending: [],
            queued: [],
          }),
        );
      }
    });
  });
  await page.route('**/api/chats', (route) => route.fulfill({ json: { chats: account.chats } }));
  await page.route('**/api/chats/folders', (route) => route.fulfill({ json: { folders: [] } }));
  await page.route('**/api/settings', (route) =>
    route.fulfill({
      json: {
        preferences: { ...DEFAULT_SHARED_SETTINGS, ...account.preferences },
        account: null,
        devices: [],
      },
    }),
  );
  return account;
}

interface Socket {
  ws: WebSocketRoute;
  account: Account;
  sent: Array<Record<string, unknown>>;
  screen(pages: object[], focus: string | null, cards?: object[]): void;
  timers(timers: object[]): void;
}

async function open(page: Page, acct: Partial<Account> = {}): Promise<Socket> {
  const socket = {} as Socket;
  socket.account = await playAccount(page, acct);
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
  await expect(page.locator('.i-a .time')).toHaveText(/^\d\d:\d\d$/);
  await expect(page.locator('.i-a .day')).toBeVisible();
  await expect(page.locator('.tabs')).toBeHidden();
});

test('reloads itself, once, when the server serves a newer build than the page came from', async ({
  page,
}) => {
  const s = await open(page);
  const served = (await (await page.request.get('/app/version.json')).json()) as { bundle: string };
  // The name the server takes from the app's own page.
  expect(await (await page.request.get('/app/index.html')).text()).toContain(
    `src="/app/${served.bundle}"`,
  );
  const loads = countLoads(page);
  s.account.push(greeting(served.bundle));
  await page.waitForTimeout(1000);
  expect(loads()).toBe(0);
  s.account.push(greeting(NEXT_BUILD));
  await expect.poll(loads).toBe(1);
  // A server that still names another build does not set the screen reloading for ever.
  await expect.poll(() => s.account.sent.filter((f) => f.type === 'hello').length).toBe(2);
  s.account.push(greeting(NEXT_BUILD));
  await page.waitForTimeout(1000);
  expect(loads()).toBe(1);
});

test('opens its control socket with a proof of its key, and a token that ran out is renewed, not dropped', async ({
  page,
}) => {
  await playAccount(page);
  const fresh = `h.${b64({ surface_id: 'scr1', surface_kind: 'screen', exp: 9_999_999_999 })}.s`;
  const signedWith: string[] = [];
  await page.route('**/api/auth/renew', (route) => {
    signedWith.push((route.request().postDataJSON() as { credential: string }).credential);
    return route.fulfill({ json: { credential: fresh } });
  });
  await page.addInitScript((t) => {
    if (!localStorage.getItem('patch.screen.token.v1')) {
      localStorage.setItem('patch.screen.token.v1', t);
    }
  }, TOKEN);
  const dials: string[][] = [];
  await page.routeWebSocket('**/device/control', (ws) => {
    dials.push(ws.protocols());
    if (dials.length === 1) void ws.close({ code: 4401, reason: 'credential expired' });
  });
  await page.goto(PAGE);
  await expect.poll(() => dials.length).toBe(2);
  expect(signedWith).toEqual([TOKEN]);
  expect(dials.map(([name, token]) => [name, token])).toEqual([
    ['patch.device', TOKEN],
    ['patch.device', fresh],
  ]);
  for (const [, , proof] of dials) expect(proof).toMatch(/^\d{10}\.[\w-]{86}$/);
});

test('a lone timer fills the screen; its buttons act on it', async ({ page }) => {
  const s = await open(page);
  s.screen([], null);
  s.timers([timerOf('t1', 'Pasta')]);
  await expect(page.locator('.tm-a .tl')).toHaveText('Pasta');
  await expect(page.locator('.rg .rn')).toHaveText(/^6:2\d$/);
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
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect
    .poll(() => s.sent.find((f) => f.type === 'timer_stopped'))
    .toEqual({ type: 'timer_stopped', timerId: 't1' });
});

const BAR_SIZE = { width: 1333, height: 752 };
test(`several timers on the clock cover nothing, and none is cut off in the bar`, async ({
  page,
}) => {
  await page.setViewportSize(BAR_SIZE);
  const s = await open(page);
  s.timers([
    timerOf('t1', 'Baste turkey'),
    timerOf('t2', 'Potatoes'),
    timerOf('t3', 'Bread sauce'),
  ]);
  await expect(page.locator('.tchip')).toHaveCount(3);
  const boxes = async (sel: string) =>
    page.locator(sel).evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()));
  const chips = await boxes('.tchip');
  const others = await boxes('.edge, .call-dock .btn, .i-a .day, .i-a .time');
  expect(others).toHaveLength(4);
  for (const a of chips) {
    for (const b of others) {
      const apart =
        a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
      expect(apart, JSON.stringify([a, b])).toBe(true);
    }
  }
  await page.getByRole('button', { name: 'Chats' }).click();
  await expect(page.locator('.bar-host .tchip')).toHaveCount(3);
  for (const a of await boxes('.bar-host .tchip')) {
    expect(a.left).toBeGreaterThanOrEqual(0);
    expect(a.right).toBeLessThanOrEqual(BAR_SIZE.width);
  }
  await page.getByRole('button', { name: 'Clock' }).click();
  await page.locator('.tchip', { hasText: 'Potatoes' }).click();
  await expect(page.locator('.tm-a .tl')).toHaveText('Potatoes');
});

test('a page fills the box under its tab, with each timer in the bar above it; the tab closes the page', async ({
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
  await expect(page.locator('.tchip')).toHaveCount(2);
  await expect(page.locator('.bub')).toHaveCount(0);

  // Choosing another tab shows that page; the front page is only re-chosen when the server moves it.
  await page.locator('.tab', { hasText: 'Gravity' }).click();
  await expect(page.locator('.tab.on')).toContainText('Gravity');
  await expect(page.locator('iframe').nth(0)).toBeHidden();
  await expect(page.locator('iframe').nth(1)).toBeVisible();

  await page.locator('.tab', { hasText: 'Gravity' }).getByRole('button', { name: 'Close' }).click();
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
  await expect(page.locator('.tabs')).toHaveCount(0);
  await expect(page.locator('.pg.full')).toBeVisible();
  await page.locator('.dismiss-full').click();
  await expect
    .poll(() => s.sent.find((f) => f.type === 'screen_dismissed'))
    .toEqual({ type: 'screen_dismissed', pageId: 'a' });
});

test('a bubble can be dragged anywhere, even across a page', async ({ page }) => {
  const s = await open(page);
  s.screen([pageOf('a', 'A', '<p>page</p>', true)], 'a');
  s.timers([timerOf('t1', 'Pasta')]);
  const bubble = page.locator('.bub');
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

test('a ringing timer takes the screen with Stop and Snooze; stopping it returns to what was showing', async ({
  page,
}) => {
  const s = await open(page);
  s.screen([pageOf('a', 'A', '<p>page</p>')], 'a');
  s.timers([timerOf('t1', 'Eggs', { state: 'ringing', endsAt: Date.now() - 1000 })]);
  await expect(page.locator('.al-c')).toBeVisible();
  await expect(page.locator('.al-c .w')).toHaveText('Eggs');
  const requests: unknown[] = [];
  await page.route('**/api/timers', (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true, message: 'ok' } });
  });
  await page.getByRole('button', { name: 'Snooze 5 min' }).click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests).toEqual([
    { action: 'cancel', timer: 't1' },
    { action: 'set', seconds: 300, label: 'Eggs' },
  ]);
  s.timers([]);
  await expect(page.locator('.al-c')).toBeHidden();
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

// A server that failed while checking the token is not a refusal (spec/10 §
// Renewal): the screen keeps its token and dials again.
test('a server fault checking the token keeps it and reconnects', async ({ page }) => {
  const s = await open(page);
  s.ws.close({ code: 4401, reason: 'auth error' });
  await expect(page.locator('.setup')).toHaveCount(0);
  await expect
    .poll(() => s.sent.filter((f) => f.type === 'hello').length, { timeout: 10_000 })
    .toBe(2);
  expect(await page.evaluate(() => localStorage.getItem('patch.screen.token.v1'))).toBe(TOKEN);
});

const stored = (page: Page) => page.evaluate(() => localStorage.getItem('patch.screen.token.v1'));

test('a token in the address is kept only after the person confirms, and leaves the address', async ({
  page,
}) => {
  const hellos: string[] = [];
  await page.routeWebSocket(
    '**/device/control',
    (ws) => void ws.onMessage((m) => hellos.push(String(m))),
  );
  await page.goto(`${PAGE}#token=${encodeURIComponent(TOKEN)}`);
  await expect(page.locator('.setup.pair')).toContainText('Set up this screen?');
  expect(new URL(page.url()).hash).toBe('');
  expect(await stored(page)).toBeNull();
  expect(hellos).toHaveLength(0);
  await page.getByRole('button', { name: 'Set up' }).click();
  await expect.poll(() => stored(page)).toBe(TOKEN);
  await expect.poll(() => hellos.length).toBe(1);
});

test('the app reopening its own display is not asked, though the display has renewed its token', async ({
  page,
}) => {
  await page.routeWebSocket('**/device/control', () => undefined);
  await page.goto(`${PAGE}#token=${encodeURIComponent(TOKEN)}`);
  await page.getByRole('button', { name: 'Set up' }).click();
  await expect.poll(() => stored(page)).toBe(TOKEN);
  const renewed = `${TOKEN}-renewed`;
  await page.evaluate((t) => localStorage.setItem('patch.screen.token.v1', t), renewed);

  await page.goto('about:blank');
  await page.goto(`${PAGE}#token=${encodeURIComponent(TOKEN)}`);
  await expect(page.locator('.home, .i-a').first()).toBeVisible();
  await expect(page.locator('.setup')).toHaveCount(0);
  expect(await stored(page)).toBe(renewed);
});

test('a link cannot take over a screen that is set up: declining keeps its token', async ({
  page,
}) => {
  await page.routeWebSocket('**/device/control', () => undefined);
  await page.goto(`${PAGE}#token=${encodeURIComponent(TOKEN)}`);
  await page.getByRole('button', { name: 'Set up' }).click();
  await expect.poll(() => stored(page)).toBe(TOKEN);

  const other = `x.${b64({ surface_id: 'scr2', surface_kind: 'screen' })}.theirs`;
  await page.goto('about:blank');
  await page.goto(`${PAGE}#token=${encodeURIComponent(other)}`);
  await expect(page.locator('.setup.pair')).toContainText('Replace the screen set up here?');
  expect(await stored(page)).toBe(TOKEN);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('.setup')).toHaveCount(0);
  expect(await stored(page)).toBe(TOKEN);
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
  await expect(page.locator('.i-a .card')).toHaveCount(2);
  await expect(page.locator('.i-a .card').first()).toContainText('Bins out tonight');
  await expect(page.locator('.i-a .card .d')).toHaveText('Green bin too');
  await expect(page.locator('.strip')).toHaveCount(0);

  await page.locator('.i-a .card', { hasText: 'Post the form' }).click();
  await expect
    .poll(() => s.sent.find((f) => f.type === 'card_dismissed'))
    .toEqual({ type: 'card_dismissed', cardId: 'c2' });
  // The card stays until the server says it is gone: the page never decides that itself.
  await expect(page.locator('.i-a .card')).toHaveCount(2);
  s.screen([], null, cards.slice(0, 1));
  await expect(page.locator('.i-a .card')).toHaveCount(1);

  // With a page showing, the same cards are a strip; a full-screen page has none.
  s.screen([pageOf('a', 'Carbonara', '<h1>Hi</h1>')], 'a', cards.slice(0, 1));
  await expect(page.locator('.strip .card')).toHaveCount(1);
  await expect(page.locator('.i-a')).toBeHidden();
  s.screen([pageOf('a', 'Carbonara', '<h1>Hi</h1>', true)], 'a', cards.slice(0, 1));
  await expect(page.locator('.strip')).toHaveCount(0);

  // Gone from the server: gone from the page, and the clock stays clean.
  s.screen([], null, []);
  await expect(page.locator('.i-a .card')).toHaveCount(0);
  await expect(page.locator('.i-a .gl')).toHaveCount(0);
});

test('inside the TV app the page opens no socket: the app hands it frames and takes its own', async ({
  page,
}) => {
  const sockets: string[] = [];
  page.on('websocket', (ws) => ws.url().includes('/device/control') && sockets.push(ws.url()));
  await page.addInitScript((t) => {
    const w = window as unknown as { PatchTvChannel: object; sentToApp: string[] };
    w.sentToApp = [];
    const channel = {
      onmessage: null as ((e: { data: string }) => void) | null,
      postMessage(m: string) {
        const message = JSON.parse(m) as { kind: string; frame?: object };
        if (message.kind === 'token') channel.onmessage?.({ data: t });
        else w.sentToApp.push(JSON.stringify(message.frame));
      },
    };
    w.PatchTvChannel = channel;
    const signer = {
      onmessage: null as ((e: { data: string }) => void) | null,
      postMessage: () =>
        signer.onmessage?.({ data: JSON.stringify({ token: 'the-tvs', proof: '1.signed' }) }),
    };
    Object.assign(w, { PatchTvCredential: signer });
  }, TOKEN);
  const asked: Array<Record<string, string>> = [];
  await page.route('**/api/timers', (route) => {
    asked.push(route.request().headers());
    return route.fulfill({ json: { ok: true, message: 'ok' } });
  });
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
  await page.locator('.tab', { hasText: 'Note' }).getByRole('button', { name: 'Close' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { sentToApp: string[] }).sentToApp))
    .toEqual([JSON.stringify({ type: 'screen_dismissed', pageId: 'p1' })]);
  // A call of the page's own shows the token and the proof only the app can make.
  await page.evaluate(
    (f) => (window as unknown as { patchFrame: (j: string) => void }).patchFrame(f),
    JSON.stringify({ type: 'timers', serverNow: Date.now(), timers: [timerOf('t1', 'Pasta')] }),
  );
  await page.locator('.tchip', { hasText: 'Pasta' }).click();
  await page.getByRole('button', { name: '+1 min' }).click();
  await expect.poll(() => asked.length).toBe(1);
  expect(asked[0]).toMatchObject({
    authorization: 'Bearer the-tvs',
    'x-patch-device-proof': '1.signed',
  });
  expect(sockets).toEqual([]);

  // A release restarts the server, so the app says it is connected again.
  const loads = countLoads(page);
  const connected = (): Promise<void> =>
    page.evaluate(() =>
      (window as unknown as { patchStatus: (t: string) => void }).patchStatus(''),
    );
  await connected();
  await page.waitForTimeout(1000);
  expect(loads()).toBe(0);
  await page.route('**/app/version.json', (r) => r.fulfill({ json: { bundle: NEXT_BUILD } }));
  await connected();
  await expect.poll(loads).toBe(1);
});

// --- the tablet design: chats, a chat, day and night, both ways up -----------

const chatsOnAccount = (): object[] => [
  chatOf('c1', 'Delivery plan review', 'waiting_for_user', {
    chatStatus: {
      state: 'waiting_for_user',
      since: Date.now(),
      message: 'Merge or hold the release?',
    },
  }),
  chatOf('c2', 'Voice call fixes', 'running'),
  chatOf('c3', 'Meal plan', 'idle'),
  chatOf('c4', 'Garden notes', 'idle', { lastUpdated: Date.now() - 90_000_000 }),
];

test('the Chats tab counts the active chats and opens the list: waiting on you, then working, then idle', async ({
  page,
}) => {
  const s = await open(page, { chats: chatsOnAccount() });
  s.screen([], null);
  await expect(page.locator('.edge .bd')).toHaveText('2');
  await page.getByRole('button', { name: 'Chats' }).click();
  await expect(page.locator('.hd h1')).toHaveText('Chats');
  const groups = page.locator('.grp');
  await expect(groups).toHaveText(['Waiting on you', 'Working', 'Idle']);
  await expect(page.locator('.big-row')).toContainText('Delivery plan review');
  await expect(page.locator('.big-row')).toContainText('Merge or hold the release?');
  await expect(page.locator('.row')).toContainText('Voice call fixes');
  await expect(page.locator('.min-row')).toHaveCount(2);
  await page.getByRole('button', { name: 'Clock' }).click();
  await expect(page.locator('.i-a .time')).toBeVisible();
});

test('a chat opens as a thread with its state and recent messages, and the big buttons', async ({
  page,
}) => {
  const s = await open(page, {
    chats: chatsOnAccount(),
    messages: {
      c1: [
        { role: 'user', content: 'Can you check why the release is stuck?' },
        { role: 'assistant', content: 'The build is green. **Merge now, or hold?**' },
      ],
    },
  });
  s.screen([], null);
  await page.getByRole('button', { name: 'Chats' }).click();
  await page.getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('.cd h1')).toHaveText('Delivery plan review');
  await expect(page.locator('.cd .chip')).toHaveCount(0);
  await expect(page.locator('.m.me')).toHaveText('Can you check why the release is stuck?');
  await expect(page.locator('.m.ag')).toHaveText('The build is green. Merge now, or hold?');
  await expect(page.getByRole('button', { name: 'Call', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Dictate' })).toBeVisible();
  // The chat is the one the screen follows while it is open.
  await expect
    .poll(() => s.account.sent.some((f) => f.type === 'chat.history_request' && f.chatId === 'c1'))
    .toBe(true);
  await page.getByRole('button', { name: 'Chats' }).first().click();
  await expect(page.locator('.hd h1')).toHaveText('Chats');
});

test('?theme= forces day or night, and the clock decides otherwise (dark 19:00 to 07:00)', async ({
  page,
}) => {
  await page.clock.install({ time: new Date(2026, 11, 1, 20, 0) });
  await open(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.clock.setFixedTime(new Date(2026, 11, 1, 12, 0));
  await page.clock.runFor(1000);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

for (const [name, size] of [
  ['landscape', { width: 2000, height: 1200 }],
  ['portrait', { width: 1200, height: 2000 }],
] as const) {
  test(`every layout fits a ${name} tablet`, async ({ page }, info) => {
    await page.setViewportSize(size);
    await playAccount(page, {
      chats: chatsOnAccount(),
      messages: {
        c1: [
          { role: 'user', content: 'Can you check why the release is stuck?' },
          {
            role: 'assistant',
            content:
              'The build is green but one change touches the host restart path. Merge now, or hold until the run finishes?',
          },
        ],
      },
    });
    const sock = {} as { ws: WebSocketRoute };
    await page.addInitScript((t) => localStorage.setItem('patch.screen.token.v1', t), TOKEN);
    await page.routeWebSocket('**/device/control', (ws) => {
      sock.ws = ws;
      ws.onMessage(() => undefined);
    });
    await page.goto(`${PAGE}?theme=day`);
    await expect.poll(() => sock.ws).toBeTruthy();
    const screen = (pages: object[], focus: string | null, cards: object[] = []): void =>
      sock.ws.send(JSON.stringify({ type: 'screen', pages, focus, cards }));
    const timers = (t: object[]): void =>
      sock.ws.send(JSON.stringify({ type: 'timers', serverNow: Date.now(), timers: t }));
    const shoot = async (view: string): Promise<void> => {
      // Nothing runs off the screen, and nothing needs scrolling.
      const over = await page.evaluate(() => {
        const w = document.documentElement;
        return { x: w.scrollWidth - w.clientWidth, y: w.scrollHeight - w.clientHeight };
      });
      expect(over, `${view} overflows`).toEqual({ x: 0, y: 0 });
      await page.screenshot({ path: info.outputPath(`${view}-${name}.png`) });
    };
    const cards = [
      { id: 'k1', text: 'Dentist', detail: '15:30 · Park Street' },
      { id: 'k2', text: 'Bins out tonight' },
    ];

    screen([], null, cards);
    await expect(page.locator('.i-a .card')).toHaveCount(2);
    await shoot('idle');

    await page.getByRole('button', { name: 'Chats' }).click();
    await expect(page.locator('.big-row')).toBeVisible();
    await shoot('chats');
    await page.getByRole('button', { name: 'Open' }).click();
    await expect(page.locator('.m.ag')).toBeVisible();
    for (const part of ['.cd .hd', '.thread', '.foot .acts']) {
      const box = (await page.locator(part).boundingBox())!;
      expect(box.x + box.width, `${part} runs off the side`).toBeLessThanOrEqual(size.width);
    }
    await shoot('chat');
    await page.getByRole('button', { name: 'Chats' }).first().click();
    await page.getByRole('button', { name: 'Clock' }).click();

    screen(
      [{ id: 'p', title: 'Soup', html: '<h2>Roast tomato soup</h2>', fullscreen: false }],
      'p',
      cards,
    );
    timers([timerOf('t1', 'Pasta')]);
    await expect(page.locator('.tchip')).toHaveCount(1);
    await shoot('page');

    screen([], null);
    await expect(page.locator('.tm-a .tl')).toHaveText('Pasta');
    await shoot('timer');

    timers([timerOf('t1', 'Pasta', { state: 'ringing', endsAt: Date.now() - 1000 })]);
    await expect(page.locator('.al-c')).toBeVisible();
    await shoot('alarm');
  });
}

// --- dictating into a chat ----------------------------------------------------

test.describe('dictation', () => {
  test('Dictate listens, shows the live words, and Send puts them into that chat as a message', async ({
    page,
  }) => {
    const s = await open(page, {
      chats: chatsOnAccount(),
      preferences: { voiceTrustedDevices: ['scr1'] },
    });
    await page.route('**/api/auth/me', (r) =>
      r.fulfill({ json: { account: { accountId: 'a', userPublicKey: 'k', createdAt: 0 } } }),
    );
    await page.route('**/api/voice/token', (r) =>
      r.fulfill({
        json: {
          token: 't',
          sessionId: 'sess1',
          audioUrl: '/audio/sess1',
          expiresAt: Date.now() + 60_000,
        },
      }),
    );
    await page.routeWebSocket(/\/audio\//, (ws) => {
      ws.onMessage((m) => {
        if (typeof m !== 'string') return;
        const f = JSON.parse(m) as { type: string; sessionId: string };
        if (f.type === 'audio.session_start') {
          ws.send(
            JSON.stringify({ type: 'audio.state', sessionId: f.sessionId, state: 'listening' }),
          );
          ws.send(
            JSON.stringify({
              type: 'audio.transcript_partial',
              sessionId: f.sessionId,
              text: 'Merge it once the tests pass',
            }),
          );
        }
      });
    });
    await page.route('**/api/voice/transcribe', (r) =>
      r.fulfill({ json: { ok: true, transcript: 'Merge it once the tests pass' } }),
    );
    s.screen([], null);
    await page.getByRole('button', { name: 'Chats' }).click();
    await page.getByRole('button', { name: 'Open' }).click();
    await expect(page.locator('.cd h1')).toHaveText('Delivery plan review');

    await page.getByRole('button', { name: 'Dictate' }).click();
    await expect(page.locator('.dict .tp')).toContainText('Listening');
    await expect(page.locator('.dict .w')).toContainText('Merge it once the tests pass');
    // Nothing is sent until Send.
    expect(s.account.sent.some((f) => f.type === 'chat.input')).toBe(false);

    await page.getByRole('button', { name: 'Send' }).click();
    await expect
      .poll(() => s.account.sent.find((f) => f.type === 'chat.input'))
      .toMatchObject({ chatId: 'c1', message: 'Merge it once the tests pass' });
    await expect(page.locator('.dict')).toHaveCount(0);
    await expect(page.locator('.m.me').last()).toHaveText('Merge it once the tests pass');
  });

  test('a screen that does not trust everyone says why and opens no session', async ({ page }) => {
    const s = await open(page, { chats: chatsOnAccount() });
    let minted = 0;
    await page.route('**/api/voice/token', (r) => {
      minted += 1;
      return r.fulfill({ status: 500, json: {} });
    });
    s.screen([], null);
    await page.getByRole('button', { name: 'Chats' }).click();
    await page.getByRole('button', { name: 'Open' }).click();
    await page.getByRole('button', { name: 'Dictate' }).click();
    await expect(page.getByText('This screen cannot tell who is using it')).toBeVisible();
    await expect(page.locator('.dict')).toHaveCount(0);
    expect(minted).toBe(0);
  });

  test('Cancel drops the dictation without sending anything', async ({ page }) => {
    const s = await open(page, {
      chats: chatsOnAccount(),
      preferences: { voiceTrustedDevices: ['scr1'] },
    });
    await page.route('**/api/auth/me', (r) =>
      r.fulfill({ json: { account: { accountId: 'a', userPublicKey: 'k', createdAt: 0 } } }),
    );
    await page.route('**/api/voice/token', (r) =>
      r.fulfill({
        json: {
          token: 't',
          sessionId: 'sess2',
          audioUrl: '/audio/sess2',
          expiresAt: Date.now() + 60_000,
        },
      }),
    );
    await page.routeWebSocket(/\/audio\//, () => undefined);
    s.screen([], null);
    await page.getByRole('button', { name: 'Chats' }).click();
    await page.getByRole('button', { name: 'Open' }).click();
    await page.getByRole('button', { name: 'Dictate' }).click();
    await expect(page.locator('.dict .tp')).toContainText('Listening');
    // A release that lands meanwhile waits for the dictation to be over.
    const loads = countLoads(page);
    s.account.push(greeting(NEXT_BUILD));
    await page.waitForTimeout(1000);
    expect(loads()).toBe(0);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator('.dict')).toHaveCount(0);
    await expect.poll(loads).toBe(1);
    expect(s.account.sent.some((f) => f.type === 'chat.input')).toBe(false);
  });

  for (const [way, size] of [
    ['landscape', { width: 1333, height: 800 }],
    ['portrait', { width: 800, height: 1333 }],
  ] as const) {
    test(`dictating over an artifact keeps the page on screen (${way})`, async ({ page }, info) => {
      await page.setViewportSize(size);
      const url = '/api/chats/c1/artifact/a1';
      await page.route(`**${url}*`, (r) =>
        r.fulfill({ contentType: 'text/html', body: '<h1>The plan</h1>' }),
      );
      await page.route('**/api/auth/me', (r) =>
        r.fulfill({ json: { account: { accountId: 'a', userPublicKey: 'k', createdAt: 0 } } }),
      );
      await page.route('**/api/voice/token', (r) =>
        r.fulfill({
          json: {
            token: 't',
            sessionId: 'sess3',
            audioUrl: '/audio/sess3',
            expiresAt: Date.now() + 60_000,
          },
        }),
      );
      await page.routeWebSocket(/\/audio\//, (ws) => {
        ws.onMessage((m) => {
          if (typeof m !== 'string') return;
          const f = JSON.parse(m) as { type: string; sessionId: string };
          if (f.type !== 'audio.session_start') return;
          const say = (frame: object): void =>
            ws.send(JSON.stringify({ sessionId: f.sessionId, ...frame }));
          say({ type: 'audio.state', state: 'listening' });
          say({ type: 'audio.transcript_partial', text: 'The potatoes are in' });
        });
      });
      const s = await open(page, {
        chats: [chatOf('c1', 'Christmas dinner', 'waiting_for_user')],
        preferences: { voiceTrustedDevices: ['scr1'] },
        messages: {
          c1: [
            {
              type: 'chat.artifact',
              chatId: 'c1',
              seq: 0,
              artifactId: 'a1',
              title: 'Christmas plan',
              url,
              path: 'plan.html',
              ref: { kind: 'artifact', chatId: 'c1', artifactId: 'a1' },
              updatedAt: Date.now(),
            } as { type: 'chat.artifact' },
          ],
        },
      });
      s.screen([], null);
      await page.getByRole('button', { name: 'Chats' }).click();
      await page.getByRole('button', { name: 'Open' }).click();
      await page.locator('.made', { hasText: 'Christmas plan' }).click();
      const frame = page.locator('iframe[title="Christmas plan"]');
      await expect(frame).toBeVisible();
      await page.getByRole('button', { name: 'Dictate' }).click();
      await expect(page.locator('.said')).toHaveText('The potatoes are in');
      await expect(frame).toBeVisible();
      const page0 = (await frame.boundingBox())!;
      const send = (await page.getByRole('button', { name: 'Send' }).boundingBox())!;
      expect(send.y + send.height).toBeLessThanOrEqual(page0.y);
      expect(page0.y + page0.height).toBe(size.height);
      await page.screenshot({ path: info.outputPath('talk.png') });
      await page.getByRole('button', { name: 'Cancel' }).click();
      await expect(page.locator('.said')).toBeHidden();
      await expect(frame).toBeVisible();

      // A call with Speak off runs over the page the same way.
      await page.evaluate(() => localStorage.setItem('patch.screen.speaks', 'no'));
      await page.getByRole('button', { name: 'Call', exact: true }).click();
      await expect(page.locator('.said')).toHaveText('The potatoes are in');
      const speak = page.getByRole('button', { name: 'Speak' });
      await expect(speak).toHaveAttribute('aria-pressed', 'false');
      await expect(frame).toBeVisible();
      const end = (await page.getByRole('button', { name: 'End' }).boundingBox())!;
      expect(end.x + end.width).toBeGreaterThan(size.width * 0.95);
      await page.screenshot({ path: info.outputPath('call.png') });
      await page.getByRole('button', { name: 'End' }).click();
      await expect(speak).toHaveCount(0);
    });
  }
});

test('an artifact published before the part of the chat that is loaded still has its button', async ({
  page,
}) => {
  const s = await open(page, {
    chats: [chatOf('c1', 'Christmas dinner', 'waiting_for_user')],
    messages: { c1: [{ role: 'assistant', content: 'Turn the potatoes.' }] },
  });
  let plan = 'The plan';
  const url = '/api/chats/c1/artifact/a1';
  const ref = { kind: 'artifact', chatId: 'c1', artifactId: 'a1' };
  const made = { artifactId: 'a1', title: 'Christmas plan', path: 'plan.html', url, ref, seq: 1 };
  await page.route('**/api/chats/c1/artifacts', (r) =>
    r.fulfill({
      json: {
        artifacts: [
          {
            ...made,
            artifactId: 'pad-p1',
            title: 'A Pad',
            url: '/pads/p1',
            ref: { kind: 'pad', padId: 'p1' },
            updatedAt: 3,
          },
          { ...made, updatedAt: 2 },
          { ...made, artifactId: 'a0', title: 'Old' },
        ],
      },
    }),
  );
  await page.route(`**${url}/view`, (r) => r.fulfill({ json: { url: `${url}?link=x` } }));
  await page.route(`**${url}?**`, (r) =>
    r.fulfill({ contentType: 'text/html', body: `<h1>${plan}</h1>` }),
  );
  s.screen([], null);
  await page.getByRole('button', { name: 'Chats' }).click();
  await page.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByRole('button', { name: 'A Pad' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Christmas plan' }).click();
  await expect(
    page.frameLocator('iframe[title="Christmas plan"]').getByText('The plan'),
  ).toBeVisible();

  // Published again: its first card is not in the loaded part, so nothing there is replaced.
  plan = 'The new plan';
  s.account.push({
    type: 'chat.artifact',
    chatId: 'c1',
    seq: 9,
    artifactId: 'a1',
    title: 'Christmas plan',
    url,
    path: 'plan.html',
    ref: { kind: 'artifact', chatId: 'c1', artifactId: 'a1' },
    updatedAt: 9,
  });
  await expect(
    page.frameLocator('iframe[title="Christmas plan"]').getByText('The new plan'),
  ).toBeVisible();
});

test('Call Patch rings the Manager', async ({ page }) => {
  const tokens: Array<Record<string, unknown>> = [];
  const s = await open(page, { chats: [chatOf('thread_manager', 'Manager', 'idle')] });
  await page.route('**/api/auth/me', (r) =>
    r.fulfill({ json: { account: { accountId: 'a', userPublicKey: 'k', createdAt: 0 } } }),
  );
  await page.route('**/api/voice/token', (r) => {
    tokens.push(r.request().postDataJSON());
    return r.fulfill({ status: 503, json: { error: 'no host in this test' } });
  });
  s.screen([], null);
  await page.getByRole('button', { name: 'Patch', exact: true }).click();
  await expect.poll(() => tokens[0]).toMatchObject({ chatId: 'thread_manager' });
  // A refused call is said on the screen, never dropped.
  await expect(page.locator('.status')).toContainText('no host in this test');
});

test('a long chat title stays inside its card, and a list longer than the screen scrolls', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 2000, height: 1200 });
  const many = Array.from({ length: 8 }, (_, i) =>
    chatOf(`i${i}`, `Idle chat number ${i}`, 'idle'),
  );
  const s = await open(page, {
    chats: [
      chatOf('w', 'Patch setup UX redesign feedback and a very long working title', 'running'),
      chatOf('c1', 'Delivery Monitor Setup', 'waiting_for_user'),
      ...many,
    ],
  });
  s.screen([], null);
  await page.getByRole('button', { name: 'Chats' }).click();
  await expect(page.locator('.row')).toBeVisible();
  const overflow = await page.locator('.row').evaluate((row) => {
    const box = row.getBoundingClientRect();
    const t = row.querySelector('.tt')!.getBoundingClientRect();
    return { below: Math.max(0, t.bottom - box.bottom), right: Math.max(0, t.right - box.right) };
  });
  expect(overflow).toEqual({ below: 0, right: 0 });
  await page.screenshot({ path: info.outputPath('long-title.png') });
  const scrolls = await page
    .locator('.lst2')
    .evaluate(
      (el) => el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === 'auto',
    );
  expect(scrolls).toBe(true);
});

// --- in the kitchen: a page that remembers, a thread that scrolls, timers everywhere ---

const steps = (...names: string[]): string =>
  names.map((n) => `<label><input type="checkbox">${n}</label>`).join('');

test('a tick on a page is kept with nothing asked of the page, and finds its step again after an update', async ({
  page,
}) => {
  const s = await open(page);
  s.screen([pageOf('a', 'Dinner', `<!doctype html>${steps('Turkey in', 'Baste')}`)], 'a');
  const frame = page.frameLocator('iframe');
  await frame.getByLabel('Baste').check();
  await expect
    .poll(() => s.sent.filter((f) => f.type === 'screen_state').at(-1))
    .toEqual({ type: 'screen_state', pageId: 'a', state: '{"Baste":true}' });
  s.screen([pageOf('a', 'Dinner', steps('Oven on', 'Turkey in', 'Rest', 'Baste'))], 'a');
  await expect(frame.getByLabel('Oven on')).not.toBeChecked();
  await expect(frame.getByLabel('Turkey in')).not.toBeChecked();
  await expect(frame.getByLabel('Baste')).toBeChecked();
  await frame.getByLabel('Baste').uncheck();
  await expect
    .poll(() => s.sent.filter((f) => f.type === 'screen_state').at(-1)?.['state'])
    .toBe('{"Baste":false}');
});

test('a page opened afresh gets its ticks back, whether it is plain or draws itself, and its script hears of them', async ({
  page,
}) => {
  const s = await open(page);
  // Draws its own list, and again on every change: the worst case for putting ticks back.
  const drawsItself = `<div id="l"></div><p id="n">0</p><script>
    let heard = 0;
    const draw = () => { l.innerHTML = ${JSON.stringify(steps('Turkey in', 'Baste'))}; };
    document.addEventListener('change', () => { n.textContent = ++heard; draw(); });
    setTimeout(draw, 50);</script>`;
  s.ws.send(
    JSON.stringify({
      type: 'screen',
      pages: [pageOf('a', 'Plain', steps('Turkey in', 'Baste')), pageOf('b', 'Drawn', drawsItself)],
      focus: 'a',
      cards: [],
      states: { a: '{"Baste":true}', b: '{"Baste":true}' },
    }),
  );
  await expect(page.frameLocator('iframe[title=Plain]').getByLabel('Baste')).toBeChecked();
  await page.locator('.tab', { hasText: 'Drawn' }).click();
  const drawn = page.frameLocator('iframe[title=Drawn]');
  await expect(drawn.locator('#n')).toHaveText('1');
  await expect(drawn.getByLabel('Baste')).toBeChecked();
  await expect(drawn.getByLabel('Turkey in')).not.toBeChecked();
  await drawn.getByLabel('Turkey in').check({ force: true });
  await expect(drawn.locator('#n')).toHaveText('2');
  await expect(drawn.getByLabel('Turkey in')).toBeChecked();
});

const longChat = Array.from({ length: 40 }, (_, i) => ({
  role: i % 2 === 0 ? ('user' as const) : ('assistant' as const),
  content: i % 2 === 0 ? `Question ${i}` : `Answer ${i}. Baste the turkey, then turn the potatoes.`,
}));

test('a chat is large, opens at its newest line, scrolls back, and stays put while more arrives', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1333, height: 800 });
  const s = await open(page, {
    chats: [chatOf('c1', 'Christmas dinner', 'waiting_for_user')],
    messages: { c1: longChat },
  });
  s.screen([], null);
  await page.getByRole('button', { name: 'Chats' }).click();
  await page.getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('.m.ag').last()).toBeInViewport();
  const size = await page
    .locator('.m.ag')
    .last()
    .evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
  expect(size).toBeGreaterThan(40);

  const msgs = page.locator('.msgs');
  await msgs.hover();
  await page.mouse.wheel(0, -1500);
  await expect(page.getByRole('button', { name: 'Latest' })).toBeVisible();
  const at = await msgs.evaluate((e) => e.scrollTop);
  s.account.push({
    type: 'chat.message',
    chatId: 'c1',
    seq: 40,
    role: 'assistant',
    content: 'New',
  });
  await expect(page.locator('.m.ag').last()).toHaveText('New');
  expect(await msgs.evaluate((e) => e.scrollTop)).toBe(at);
  await page.getByRole('button', { name: 'Latest' }).click();
  await expect(page.locator('.m.ag').last()).toBeInViewport();
});

const THREE_TIMERS_SIZE = { width: 1333, height: 752 };
test(`with three timers up, a page and a chat keep most of the screen`, async ({ page }) => {
  await page.setViewportSize(THREE_TIMERS_SIZE);
  const s = await open(page, {
    chats: [chatOf('c1', 'Christmas dinner for eight with all the trimmings', 'waiting_for_user')],
    messages: { c1: longChat },
  });
  s.screen([pageOf('a', 'Dinner plan', '<p>plan</p>')], 'a');
  s.timers([
    timerOf('t1', 'Baste turkey'),
    timerOf('t2', 'Potatoes'),
    timerOf('t3', 'Bread sauce'),
  ]);
  const share = async (sel: string): Promise<number> => {
    const b = (await page.locator(sel).boundingBox())!;
    return (b.width * b.height) / (THREE_TIMERS_SIZE.width * THREE_TIMERS_SIZE.height);
  };
  const whole = async (): Promise<void> => {
    const slot = (await page.locator('.bar-slot').boundingBox())!;
    for (const c of await page.locator('.tchip').all()) {
      const b = (await c.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(slot.x - 1);
      expect(b.x + b.width).toBeLessThanOrEqual(slot.x + slot.width + 1);
    }
  };
  await expect(page.locator('.tchip')).toHaveCount(3);
  expect(await share('.pg')).toBeGreaterThan(0.78);
  await whole();
  await page.getByRole('button', { name: 'Chats' }).click();
  await page.getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('.m.ag').last()).toBeInViewport();
  expect(await share('.thread')).toBeGreaterThan(0.66);
  await whole();
});

test('timers sit at the top of the chat and open from there; the page and the chat are one tap apart', async ({
  page,
}) => {
  const s = await open(page, { chats: [chatOf('c1', 'Christmas dinner', 'waiting_for_user')] });
  s.screen([pageOf('a', 'Plan', '<p>plan</p>')], 'a');
  s.timers([
    timerOf('t2', 'Sprouts', { endsAt: Date.now() + 900_000 }),
    timerOf('t1', 'Turkey', { endsAt: Date.now() + 300_000 }),
  ]);
  await page.getByRole('button', { name: 'Chats' }).click();
  await page.getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('.tchip .n')).toHaveText(['Turkey', 'Sprouts']);
  const bar = (await page.locator('.tchip').first().boundingBox())!;
  const head = (await page.locator('.cd .hd h1').boundingBox())!;
  // One row, side by side: the thread keeps the height.
  expect(head.x + head.width).toBeLessThanOrEqual(bar.x);
  expect(bar.y).toBeLessThan(head.y + head.height);
  expect(head.y).toBeLessThan(bar.y + bar.height);

  await page.locator('.tchip', { hasText: 'Turkey' }).click();
  await expect(page.locator('.tm-a .tl')).toHaveText('Turkey');
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.locator('.cd h1')).toHaveText('Christmas dinner');

  await page.getByRole('button', { name: 'Plan' }).click();
  await expect(page.locator('.tab.on')).toContainText('Plan');
  await page.getByRole('button', { name: 'Chats' }).click();
  await expect(page.locator('.cd h1')).toHaveText('Christmas dinner');
  // A page the agent puts up comes forward over the chat.
  s.screen([pageOf('a', 'Plan', '<p>plan</p>'), pageOf('b', 'Gravy', '<p>gravy</p>')], 'b');
  await expect(page.locator('.tab.on')).toContainText('Gravy');
});

test('a call with Speak off sends what is said after a pause and keeps listening', async ({
  page,
}) => {
  // Only a screen the account trusts may send a one-way call's words.
  const s = await open(page, {
    chats: [chatOf('c1', 'Christmas dinner', 'waiting_for_user')],
    preferences: { voiceTrustedDevices: ['scr1'] },
  });
  await page.route('**/api/auth/me', (r) =>
    r.fulfill({ json: { account: { accountId: 'a', userPublicKey: 'k', createdAt: 0 } } }),
  );
  let sessions = 0;
  await page.route('**/api/voice/token', (r) => {
    sessions += 1;
    return r.fulfill({
      json: {
        token: 't',
        sessionId: `one${sessions}`,
        audioUrl: `/audio/one${sessions}`,
        expiresAt: Date.now() + 60_000,
      },
    });
  });
  await page.routeWebSocket(/\/audio\//, (ws) => {
    ws.onMessage((m) => {
      if (typeof m !== 'string') return;
      const f = JSON.parse(m) as { type: string; sessionId: string };
      if (f.type !== 'audio.session_start') return;
      ws.send(JSON.stringify({ type: 'audio.state', sessionId: f.sessionId, state: 'listening' }));
      if (f.sessionId !== 'one1') return;
      ws.send(
        JSON.stringify({
          type: 'audio.transcript_partial',
          sessionId: f.sessionId,
          text: 'The turkey is in',
        }),
      );
    });
  });
  await page.route('**/api/voice/transcribe', (r) =>
    r.fulfill({ json: { ok: true, transcript: 'The turkey is in.' } }),
  );
  s.screen([], null);
  await page.getByRole('button', { name: 'Chats' }).click();
  await page.getByRole('button', { name: 'Open' }).click();
  // The switch stays as it was last left.
  await page.evaluate(() => localStorage.setItem('patch.screen.speaks', 'no'));
  await page.getByRole('button', { name: 'Call', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Speak' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await expect(page.locator('.dict .w')).toHaveText('The turkey is in');
  await expect
    .poll(() => s.account.sent.find((f) => f.type === 'chat.input'))
    .toMatchObject({ chatId: 'c1', message: 'The turkey is in.' });
  await expect.poll(() => sessions).toBe(2);
  await expect(page.locator('.dict .tp')).toContainText('On a call');
  await page.getByRole('button', { name: 'End' }).click();
  await expect(page.getByRole('button', { name: 'Call', exact: true })).toBeVisible();
});

test('a page that keeps things itself can, and gets them back', async ({ page }) => {
  const s = await open(page);
  const counts = `<button onclick="localStorage.setItem('n', +(localStorage.getItem('n') || 0) + 1); n.textContent = localStorage.n">Add</button>
    <p id="n"></p><script>n.textContent = localStorage.getItem('n') ?? 'none'</script>`;
  s.screen([pageOf('a', 'Counter', counts)], 'a');
  const frame = page.frameLocator('iframe');
  await expect(frame.locator('#n')).toHaveText('none');
  await frame.getByRole('button', { name: 'Add' }).click();
  await expect(frame.locator('#n')).toHaveText('1');
  await expect
    .poll(() => s.sent.filter((f) => f.type === 'screen_state').at(-1)?.['state'])
    .toBe('{"saved: n":"1"}');
  s.screen([pageOf('a', 'Counter', `${counts}<p>More</p>`)], 'a');
  await expect(frame.getByText('More')).toBeVisible();
  await expect(frame.locator('#n')).toHaveText('1');
});

for (const [way, size] of [
  ['landscape', { width: 1333, height: 800 }],
  ['portrait', { width: 800, height: 1333 }],
] as const) {
  test(`an artifact is a card in its chat that opens over the screen, with timers above it (${way})`, async ({
    page,
  }, info) => {
    await page.setViewportSize(size);
    const url = '/api/chats/c1/artifact/a1?sig=x';
    let version = 1;
    // The card's address is bare: the screen asks for a signed link before loading it.
    await page.route('**/api/chats/c1/artifact/a1/view', (route) =>
      route.fulfill({ json: { url: '/api/chats/c1/artifact/a1?link=x' } }),
    );
    await page.route('**/api/chats/c1/artifact/a1?**', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><h1>Version ${version}</h1><label><input type="checkbox">Baste</label>`,
      }),
    );
    const published = (seq: number, title: string): { type: 'chat.artifact' } =>
      ({
        type: 'chat.artifact',
        chatId: 'c1',
        seq,
        artifactId: 'a1',
        title,
        url,
        path: 'plan.html',
        ref: { kind: 'artifact', chatId: 'c1', artifactId: 'a1' },
        updatedAt: Date.now(),
      }) as { type: 'chat.artifact' };
    const s = await open(page, {
      chats: [chatOf('c1', 'Christmas dinner', 'waiting_for_user')],
      messages: {
        c1: [
          { role: 'user', content: 'Make me a plan' },
          published(1, 'Christmas plan'),
          { role: 'assistant', content: 'Done.' },
        ],
      },
    });
    s.screen([], null);
    s.timers([timerOf('t1', 'Turkey')]);
    await page.getByRole('button', { name: 'Chats' }).click();
    await page.getByRole('button', { name: 'Open' }).click();
    const card = page.locator('.made', { hasText: 'Christmas plan' });
    await expect(card).toBeVisible();
    await page.screenshot({ path: info.outputPath('card.png') });
    await card.click();
    const frame = page.frameLocator('iframe[title="Christmas plan"]');
    await expect(frame.getByText('Version 1')).toBeVisible();
    await expect(page.locator('.bar-slot').getByText('Turkey')).toBeVisible();
    await page.screenshot({ path: info.outputPath('artifact.png') });
    const box = (await page.locator('iframe[title="Christmas plan"]').boundingBox())!;
    expect((box.width * box.height) / (size.width * size.height)).toBeGreaterThan(0.84);

    // The last answer floats over it from the Chat button. A swipe takes a message away, and a tap goes to the chat.
    await frame.getByLabel('Baste').check();
    await expect(page.locator('.av .clock')).toHaveText(/^\d\d:\d\d$/);
    const chat = page.getByRole('button', { name: 'Chat', exact: true });
    const said = page.locator('.said');
    await expect(said).toBeHidden();
    await chat.click();
    await expect(said).toBeVisible();
    await expect(said.locator('.m')).toHaveText(['Done.']);
    await page.screenshot({ path: info.outputPath('said.png') });
    const swipe = async (text: string): Promise<void> => {
      const m = (await said.getByText(text).boundingBox())!;
      await page.mouse.move(m.x + 5, m.y + m.height / 2);
      await page.mouse.down();
      await page.mouse.move(m.x + 90, m.y + m.height / 2, { steps: 4 });
      await page.mouse.move(m.x + 180, m.y + m.height / 2, { steps: 4 });
      await page.mouse.up();
    };
    await swipe('Done.');
    await expect(said).toBeHidden();
    await chat.click();
    await said.getByText('Done.').click();
    await expect(page.locator('iframe[title="Christmas plan"]')).toBeHidden();
    await card.click();
    await expect(frame.getByLabel('Baste')).toBeChecked();

    // A new answer shows by itself, then fades and marks the button for whoever missed it.
    await expect(chat).not.toHaveClass(/fresh/);
    // What the user sent does not pop up, whichever device it was sent from.
    s.account.push({
      type: 'chat.message',
      chatId: 'c1',
      seq: 3,
      ts: Date.now(),
      role: 'user',
      content: 'What now?',
    });
    s.account.push({
      type: 'chat.message',
      chatId: 'c1',
      seq: 4,
      ts: Date.now(),
      role: 'assistant',
      content: 'Turn the potatoes.',
    });
    await expect(said.locator('.m')).toHaveText(['Turn the potatoes.']);
    await expect(said).toBeVisible();
    await expect(said).toBeHidden({ timeout: 20_000 });
    await expect(chat).toHaveClass(/fresh/);
    await chat.click();
    await expect(said).toBeVisible();
    await expect(chat).not.toHaveClass(/fresh/);
    await chat.click();
    await expect(said).toBeHidden();

    // With more timers than the row has room for, the rest are behind a count.
    s.timers(['Turkey', 'Potatoes', 'Sprouts', 'Bread sauce'].map((n, i) => timerOf(`t${i}`, n)));
    const more = page.getByRole('button', { name: 'More timers' });
    await expect(more).toHaveText(way === 'portrait' ? '+3' : '+1');
    const [row, ctl] = await Promise.all([
      more.boundingBox(),
      page.locator('.av .ctl').boundingBox(),
    ]);
    expect(row!.x + row!.width).toBeLessThanOrEqual(ctl!.x);
    await page.screenshot({ path: info.outputPath('timers.png') });
    await more.click();
    await expect(page.locator('.tchip', { hasText: 'Bread sauce' })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('all-timers.png') });
    await page.getByRole('button', { name: 'Fewer timers' }).click();
    await expect(more).toBeVisible();

    // Leaving it and coming back finds it as it was left; publishing it again draws the new one.
    await page.getByRole('button', { name: 'Back' }).click();
    await expect(page.locator('iframe[title="Christmas plan"]')).toBeHidden();
    await card.click();
    await expect(frame.getByLabel('Baste')).toBeChecked();
    version = 2;
    s.account.push(published(5, 'Christmas plan'));
    await expect(frame.getByText('Version 2')).toBeVisible();
  });
}

test('the app is told the colour at the foot of an artifact while it is open', async ({ page }) => {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const w = window as unknown as Record<string, unknown>;
    w['feet'] = [];
    w['patchScreenCallKey'] = 'k';
    w['patchScreenFoot'] = true;
    w['ReactNativeWebView'] = {
      postMessage: (m: string) => {
        const said = JSON.parse(m) as { type: string; color: string | null };
        if (said.type === 'patch.screen.foot') (w['feet'] as unknown[]).push(said.color);
      },
    };
  });
  const s = await open(page, {
    chats: [chatOf('c1', 'Christmas dinner', 'waiting_for_user')],
    messages: { c1: [{ role: 'assistant', content: 'Done.' }] },
  });
  const url = '/api/chats/c1/artifact/a1';
  const ref = { kind: 'artifact', chatId: 'c1', artifactId: 'a1' };
  await page.route('**/api/chats/c1/artifacts', (r) =>
    r.fulfill({
      json: {
        artifacts: [
          { artifactId: 'a1', title: 'Plan', path: 'p.html', url, ref, seq: 1, updatedAt: 1 },
        ],
      },
    }),
  );
  await page.route(`**${url}/view`, (r) => r.fulfill({ json: { url: `${url}?link=x` } }));
  const side = { rev: 0, data: null, version: 'v1', base: url, acts: false };
  await page.route(`**${url}?**`, (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><head>${liveShim(side)}</head><body style="background: #fff"><nav style="position: fixed; inset: auto 0 0; height: 60px; background: #f7f2ea"><b style="display: inline-block; width: 50%; height: 60px; margin-left: 25%; background: red">Tabs</b></nav>`,
    }),
  );
  const feet = (): Promise<unknown> =>
    page.evaluate(() => (window as unknown as { feet: unknown[] }).feet);
  s.screen([], null);
  await page.getByRole('button', { name: 'Chats' }).click();
  await page.getByRole('button', { name: 'Open' }).click();
  await page.getByRole('button', { name: 'Plan' }).click();
  await expect.poll(feet).toEqual(['rgb(247, 242, 234)']);
  await page.getByRole('button', { name: 'Back' }).click();
  await expect.poll(feet).toEqual(['rgb(247, 242, 234)', null]);
});

test('the chat list keeps its order while it is open, and is newest first when opened again', async ({
  page,
}) => {
  const ago = Date.now() - 60_000;
  const chats = Array.from({ length: 5 }, (_, i) => ({
    ...chatOf(`c${i}`, `Chat ${i}`, 'running'),
    lastUpdated: ago - i,
  }));
  const s = await open(page, { chats });
  s.screen([], null);
  await page.getByRole('button', { name: 'Chats' }).click();
  const names = page.locator('.row .tt');
  await expect(names).toHaveText(['Chat 0', 'Chat 1', 'Chat 2', 'Chat 3', 'Chat 4']);
  s.account.push({
    type: 'chat.state',
    chatId: 'c3',
    chatStatus: { state: 'running', since: Date.now(), message: 'Moved on' },
    lastUpdated: Date.now(),
    lastActivityAt: Date.now(),
    permissionMode: 'default',
  });
  await expect(page.locator('.row').nth(3)).toContainText('Moved on');
  await expect(names).toHaveText(['Chat 0', 'Chat 1', 'Chat 2', 'Chat 3', 'Chat 4']);
  await page.getByRole('button', { name: 'Clock' }).click();
  await page.getByRole('button', { name: 'Chats' }).click();
  await expect(names.first()).toHaveText('Chat 3');
});

test('the chat list stays where it was scrolled when a chat changes', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 1333 });
  const chats = Array.from({ length: 40 }, (_, i) => chatOf(`c${i}`, `Chat ${i}`, 'running'));
  const s = await open(page, { chats });
  s.screen([], null);
  await page.getByRole('button', { name: 'Chats' }).click();
  await expect(page.locator('.row')).toHaveCount(40);
  const list = page.locator('.lst2');
  await list.evaluate((e) => (e.scrollTop = 700));
  s.account.push({
    type: 'chat.state',
    chatId: 'c3',
    chatStatus: { state: 'waiting_for_user', since: Date.now() },
    lastUpdated: Date.now(),
    lastActivityAt: Date.now(),
    permissionMode: 'default',
  });
  await expect(page.locator('.big-row')).toHaveCount(1);
  expect(await list.evaluate((e) => e.scrollTop)).toBeGreaterThan(600);
});

test('an artifact puts nothing to its agent until Send is pressed on the screen itself', async ({
  page,
}, info) => {
  const base = '/api/chats/c1/artifact/a1';
  await page.route(`**${base}/view`, (r) => r.fulfill({ json: { url: `${base}?link=x` } }));
  await page.route(`**${base}?**`, (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><h1>Plan</h1><script>parent.postMessage({type:'patch:artifact-action',id:'x1',at:'2026-01-01T10:00:00+00:00',text:'Step done'},'*')</script>`,
    }),
  );
  const sent: unknown[] = [];
  let trusted = false;
  await page.route(`**${base}/auto`, (r) =>
    trusted
      ? r.fulfill({ status: 204 })
      : r.fulfill({ status: 403, json: { error: 'ask_first', why: 'off', version: 'v1' } }),
  );
  await page.route(`**${base}/action`, (r) => {
    sent.push(r.request().postDataJSON());
    return r.fulfill({ status: 204 });
  });
  const s = await open(page, {
    chats: [chatOf('c1', 'Christmas dinner', 'waiting_for_user')],
    messages: {
      c1: [
        { role: 'user', content: 'Make me a plan' },
        {
          type: 'chat.artifact',
          chatId: 'c1',
          seq: 1,
          artifactId: 'a1',
          title: 'Christmas plan',
          url: base,
          path: 'plan.html',
          ref: { kind: 'artifact', chatId: 'c1', artifactId: 'a1' },
          updatedAt: Date.now(),
        } as { type: 'chat.artifact' },
      ],
    },
  });
  s.screen([], null);
  await page.getByRole('button', { name: 'Chats' }).click();
  await page.getByRole('button', { name: 'Open' }).click();
  await page.locator('.made', { hasText: 'Christmas plan' }).click();
  const ask = page.locator('.page-ask');
  await expect(ask.locator('.page-ask-text')).toHaveText('Step done');
  const send = ask.getByRole('button', { name: 'Send' });
  await expect(send).toBeEnabled();
  await page.screenshot({ path: info.outputPath('ask.png') });
  expect(sent).toEqual([]);
  await send.click();
  await expect(ask).toBeHidden();
  trusted = true;
  await page
    .frames()
    .at(-1)!
    .evaluate(() => {
      parent.postMessage({ type: 'patch:artifact-action', id: 'x2', text: 'Next' }, '*');
    });
  await expect(ask.locator('.page-ask-text')).toHaveText('1 change sent');
  await expect(send).toBeHidden();
  await page.screenshot({ path: info.outputPath('sent.png') });
  expect(sent).toEqual([{ id: 'x1', text: 'Step done' }]);
});
