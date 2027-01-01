// A run started by outside content in the signed-in browser: a person is asked once a site, for the turn
// (spec/02 § Browser — Restricted runs). The browser is a fake; what a hold lets through is in
// browser-hold.test.ts, and how long an approval lasts in the server's permit.test.ts.

import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { pageAt } from '../src/browserAddress.js';
import { placeOf, TabHold } from '../src/browserHold.js';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { createMetaStore } from '../src/meta.js';
import { digestOf } from '../src/permission/work.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { chatAuth, testControlDeps } from './helpers/controlDeps.js';
import * as control from '@patch/wire/control';
import { REQUESTS, REQUEST_IDS } from '@patch/wire/access';
import { testGate } from './helpers/gate.js';
import { withSessions } from './support/sessions.js';

const A = 'https://a.example';
const BANK = 'https://bank.example';
/** Where the test host has the account's server. */
const PATCH = 'https://patch.test';
const LOCAL_KEY = 'local-secret';

let app: FastifyInstance | undefined;
let daemon: Daemon | undefined;
let root: string | undefined;
afterEach(async () => {
  await app?.close();
  daemon?.shutdown();
  if (root) rmSync(root, { recursive: true, force: true });
});

async function setup({
  restricted = true,
  answer = 'approve' as 'approve' | 'deny',
  server = PATCH,
  /** The person has allowed the signed-in browser, and says no to the rest. */
  siteAllowed = false,
  settings = {} as Partial<Record<string, 'off' | 'ask' | 'allow'>>,
} = {}) {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'patch-browser-restricted-')));
  let id = 0;
  const d = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(join(root, 'home')),
    sdkBackend: withSessions(createMockSdkBackend()),
    ...withAvailability(fakeAccountService()),
    emit: () => undefined,
    logger: pino({ level: 'silent' }),
    generateChatId: () => `chat-${++id}`,
  });
  daemon = d;
  const spawn = () =>
    d.spawner.spawn({
      folder: root!,
      permissionMode: 'default',
      ...(restricted ? { restricted: true as const } : {}),
    });
  const mine = await spawn();
  const helper = await spawn();
  d.chatState.get(helper)!.subagent = { parentChatId: mine } as never;

  const hold = new TabHold();
  const tab = (tabId: string, place: string | undefined) => ({
    tabId,
    page: {} as never,
    place: place ?? '',
    moves: 0,
    publicOnly: place === undefined,
  });
  const tabs = new Map([
    ['t', tab('t', A)],
    ['throwaway', tab('throwaway', undefined)],
    ['unlimited', tab('unlimited', 'http://127.0.0.1:8080')],
  ]);
  /** Where each address really leads. */
  const leads: Record<string, string> = {};
  const go = (tabId: string, url: string) => {
    const at = tabs.get(tabId)!;
    at.place = leads[url] ?? placeOf(pageAt(url));
    at.moves++;
  };
  const ran: string[] = [];
  const fake = {
    ownerOf: () => mine,
    usersPlace: (t: string) => (tabs.get(t)?.publicOnly ? undefined : tabs.get(t)?.place),
    isPublicOnly: (t: string) => tabs.get(t)?.publicOnly === true,
    heldTo: (t: string, place: string, call: () => unknown) => hold.run(tabs.get(t)!, place, call),
    arrivedAt: async (t: string, place: string) =>
      hold.run(tabs.get(t)!, place, () => ({ title: `Title of ${place}`, url: place })),
    open: async (o: { url: string; profile?: string; publicOnly: boolean }) => {
      const { url } = o;
      ran.push(`open ${url}`);
      tabs.set('new', tab('new', o.profile === 'logged-out' && o.publicOnly ? undefined : ''));
      go('new', url);
      return { tabId: 'new', title: 'secret title', url: tabs.get('new')!.place };
    },
    navigate: async (t: string, _action: string, url: string) => {
      ran.push(`goto ${url}`);
      go(t, url);
      return { title: 'secret title', url: tabs.get(t)!.place };
    },
    read: async (t: string) => (ran.push(`read ${t}`), { text: `secret of ${tabs.get(t)!.place}` }),
    click: async (t: string, ref: string) => {
      ran.push(`click ${ref}`);
      if (ref === 'toBank') go(t, `${BANK}/`);
    },
    upload: async (_t: string, paths: string[]) => void ran.push(`upload ${paths.join()}`),
    close: async (t: string) => void ran.push(`close ${t}`),
    tabs: async () => [
      { tabId: 't', title: 'My balance: 12', url: `${A}/account?id=1`, profile: 'logged-in' },
      { tabId: 'throwaway', title: 'News', url: 'https://news.example/x', profile: 'logged-out' },
    ],
  };
  Object.defineProperty(d.browser, 'manager', { value: fake });
  let turn: string | undefined = 'turn-1';
  Object.defineProperty(d.turnControl, 'turnIdOf', {
    value: (c: string) => (c === mine ? turn : undefined),
  });

  const gate = testGate(answer, siteAllowed ? ['browser.use'] : [], settings);
  const digests: string[] = [];
  const a = await buildControl(
    testControlDeps({
      localKey: LOCAL_KEY,
      serverOrigin: () => server,
      daemon: d,
      gate: {
        withApproval: gate.withApproval.bind(gate),
        run: (chatId, work, options) => {
          digests.push(digestOf(work));
          return gate.run(chatId, work, options);
        },
      },
    }),
  );
  app = a;
  const call = async (route: string, body: object, headers = chatAuth(mine)) => {
    const res = await a.inject({
      method: 'POST',
      url: `/internal/browser/${route}`,
      headers,
      payload: body,
    });
    return { status: res.statusCode, body: res.json() };
  };
  return {
    call,
    ran,
    digests,
    mine,
    folder: root,
    /** What was asked other than the site, which every call on a signed-in tab asks about. */
    uses: () =>
      gate.asked
        .map(({ uses }) => uses.filter((u) => u.request !== 'browser.use'))
        .filter((uses) => uses.length > 0),
    helper,
    leads,
    moveTo: (tabId: string, place: string) => (tabs.get(tabId)!.place = place),
    listed: async () =>
      (await a.inject({ url: '/internal/browser/tabs', headers: chatAuth(mine) })).json().tabs,
    newTurn: (to: string | undefined) => (turn = to),
    asked: () =>
      gate.asked
        .flatMap(({ uses }) => uses)
        .filter((u) => u.request === 'browser.use')
        .map((u) => u.subject as { site: string; turn: string }),
    /** Every use asked about, of any request. */
    everything: () => gate.asked.flatMap(({ uses }) => uses),
  };
}

it('asks the same question for every call on a site in a turn, from a subagent too', async () => {
  const t = await setup();
  await t.call('read', { tabId: 't' });
  await t.call('click', { tabId: 't', ref: 'x' });
  await t.call('read', { tabId: 't' }, chatAuth(t.helper));
  expect(t.asked()).toEqual(Array(3).fill({ computer: 'd1', site: A, turn: 'turn-1' }));
  expect(new Set(t.digests).size).toBe(1);
});

it('lets a subagent look at a tab of the chat it works for, and asks before it acts there', async () => {
  const t = await setup({ restricted: false, answer: 'deny', siteAllowed: true });
  const helper = chatAuth(t.helper);
  expect((await t.call('read', { tabId: 't' }, helper)).status).toBe(200);
  for (const [route, body] of [
    ['click', { tabId: 't', ref: 'x' }],
    ['navigate', { tabId: 't', action: 'goto', url: `${A}/` }],
    ['close', { tabId: 't' }],
  ] as const) {
    expect((await t.call(route, body, helper)).status, route).toBe(403);
  }
  expect(t.uses().map((uses) => uses.map((u) => u.request))).toEqual(
    Array(3).fill(['chat.change']),
  );
  expect(t.ran).toEqual(['read t']);
});

it('asks another for another turn, and one of its own for each call with no turn running', async () => {
  const t = await setup();
  await t.call('read', { tabId: 't' });
  t.newTurn('turn-2');
  await t.call('read', { tabId: 't' });
  t.newTurn(undefined);
  await t.call('read', { tabId: 't' });
  await t.call('read', { tabId: 't' });
  expect(new Set(t.digests).size).toBe(4);
});

it('asks any run about each call that opens the account’s own Patch or acts in it, and to look at nothing', async () => {
  const t = await setup({ restricted: false });
  await t.call('open', { url: `${PATCH}/settings` });
  await t.call('navigate', { tabId: 't', action: 'goto', url: PATCH });
  for (let i = 0; i < 2; i++) await t.call('click', { tabId: 't', ref: 'approve' });
  await t.call('read', { tabId: 't' });
  await t.call('open', { url: `${PATCH}.example/` });
  await t.call('close', { tabId: 't' });
  const said = t
    .everything()
    .filter((u) => u.request === 'screen.use')
    .map((u) => u.subject as unknown as { change: string; patch: true });
  expect(said.map((s) => s.change)).toEqual([
    `Open "${PATCH}/settings" in the agent browser`,
    `Open "${PATCH}" in the agent browser`,
    ...Array(2).fill(expect.stringMatching(/^Use the agent browser: click .*"approve"/s)),
  ]);
  expect(said.every((s) => s.patch)).toBe(true);
  expect(t.ran).toHaveLength(7);
});

it.each([
  [PATCH, 'https://patch.test./chats'],
  [PATCH, 'https://PATCH.test.:443'],
  [PATCH, ' https:\\\\me@patch.te\nst'],
  [PATCH, 'http://patch.test/'],
  ['http://localhost:4000', 'localhost:4000/chats'],
  ['http://127.0.0.1:4000', 'http://127.1:4000/'],
])('knows the account’s own Patch at %s written as %j', async (server, url) => {
  const t = await setup({ restricted: false, answer: 'deny', server, siteAllowed: true });
  expect((await t.call('open', { url })).status).toBe(403);
  t.moveTo('t', new URL(url.startsWith('localhost') ? `http://${url}` : url).origin);
  expect((await t.call('click', { tabId: 't', ref: 'approve' })).status).toBe(403);
  expect(t.ran).toEqual([]);
});

it.each(['patch.test/chats', '//patch.test/chats', 'file:///etc/hosts'])(
  'refuses %j, which the browser would not open, without asking',
  async (url) => {
    const t = await setup();
    expect((await t.call('open', { url })).status).toBe(400);
    expect([t.asked(), t.ran]).toEqual([[], []]);
  },
);

it('asks about a site apart from the same name written with its closing dot', async () => {
  const t = await setup();
  for (const url of [`${BANK}/`, `${BANK}./`, 'localhost:3000/app']) await t.call('open', { url });
  expect(t.asked().map((s) => s.site)).toEqual([BANK, `${BANK}.`, 'http://localhost:3000']);
});

it('does nothing in the account’s own Patch when the person says no', async () => {
  const t = await setup({ restricted: false, answer: 'deny', siteAllowed: true });
  t.leads[`${A}/`] = PATCH;
  await t.call('navigate', { tabId: 't', action: 'goto', url: `${A}/` });
  expect((await t.call('click', { tabId: 't', ref: 'approve' })).status).toBe(403);
  expect((await t.call('open', { url: PATCH })).status).toBe(403);
  expect(t.ran).toEqual([`goto ${A}/`]);
});

it('runs nothing that was not approved', async () => {
  const t = await setup({ answer: 'deny' });
  for (const [route, body] of [
    ['open', { url: `${BANK}/` }],
    ['navigate', { tabId: 't', action: 'goto', url: `${BANK}/` }],
    ['read', { tabId: 't' }],
    ['click', { tabId: 't', ref: 'x' }],
    ['eval', { tabId: 't', expression: '1' }],
    ['screenshot', { tabId: 't' }],
    ['network', { tabId: 't' }],
    ['console', { tabId: 't' }],
    ['handoff', { tabId: 't', reason: 'r' }],
  ] as const) {
    expect((await t.call(route, body)).status, route).toBe(403);
  }
  expect(t.ran).toEqual([]);
  expect(t.asked().map((s) => s.site)).toEqual([BANK, BANK, ...Array(7).fill(A)]);
});

it('gives nothing of a site an address leads on to, and asks about that one next', async () => {
  const t = await setup();
  t.leads[`${A}/go`] = BANK;
  for (const [route, body] of [
    ['open', { url: `${A}/go` }],
    ['navigate', { tabId: 't', action: 'goto', url: `${A}/go` }],
  ] as const) {
    const res = await t.call(route, body);
    expect(res).toMatchObject({ status: 409, body: { error: 'tab_moved' } });
    expect(JSON.stringify(res.body)).not.toContain('secret');
  }
  expect(await t.call('read', { tabId: 't' })).toMatchObject({
    status: 200,
    body: { text: `secret of ${BANK}` },
  });
  expect(t.asked().map((s) => s.site)).toEqual([A, A, BANK]);
});

it('gives nothing of a site a click moves the tab to', async () => {
  const t = await setup();
  const res = await t.call('click', { tabId: 't', ref: 'toBank' });
  expect(res).toMatchObject({ status: 409, body: { error: 'tab_moved' } });
  expect(res.body.message).toMatch(/do not repeat it/);
});

it('says where it went when it got there', async () => {
  const t = await setup();
  expect((await t.call('open', { url: `${BANK}/` })).body).toMatchObject({
    tabId: 'new',
    title: `Title of ${BANK}`,
  });
});

it('asks nothing of a tab that reaches the public internet only, or to close one', async () => {
  const t = await setup({ answer: 'deny' });
  for (const [route, body] of [
    ['open', { url: `${BANK}/`, profile: 'logged-out' }],
    ['navigate', { tabId: 'throwaway', action: 'goto', url: `${BANK}/` }],
    ['read', { tabId: 'new' }],
    ['read', { tabId: 'throwaway' }],
    ['close', { tabId: 't' }],
  ] as const) {
    expect((await t.call(route, body)).status, route).toBe(200);
  }
  expect(t.asked()).toEqual([]);
});

it('asks about a throwaway tab that reaches this computer’s own network', async () => {
  const t = await setup({ answer: 'deny' });
  expect((await t.call('read', { tabId: 'unlimited' })).status).toBe(403);
  expect(t.asked().map((s) => s.site)).toEqual(['http://127.0.0.1:8080']);
});

it('is shown the site of a signed-in tab and not its title', async () => {
  const t = await setup();
  expect(await t.listed()).toMatchObject([
    { tabId: 't', title: '', url: A },
    { tabId: 'throwaway', title: 'News' },
  ]);
});

it('asks an ordinary run about the site alone, and a person’s own terminal nothing', async () => {
  const t = await setup({ restricted: false, answer: 'deny', siteAllowed: true });
  expect((await t.call('read', { tabId: 't' })).status).toBe(200);
  expect((await t.listed())[0].title).toContain('balance');
  await app!.close();
  daemon!.shutdown();
  const r = await setup({ answer: 'deny' });
  const person = { authorization: `Bearer ${LOCAL_KEY}` };
  const got = await r.call('read', { tabId: 't' }, person);
  expect([got.status, got.body]).toEqual([200, expect.anything()]);
  expect(t.asked()).toEqual([{ computer: 'd1', site: A, turn: 'turn-1' }]);
  expect(r.everything()).toEqual([]);
});

it.each([true, false])(
  'sends a website a file from outside the chat folder only when a person allows it (restricted: %s)',
  async (restricted) => {
    const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'patch-browser-elsewhere-')));
    try {
      const file = join(elsewhere, 'notes.txt');
      writeFileSync(file, 'private');
      for (const answer of ['deny', 'approve'] as const) {
        const t = await setup({ restricted, answer });
        const link = join(t.folder, 'innocent.txt');
        symlinkSync(file, link);
        for (const path of [file, link]) {
          const res = await t.call('upload', { tabId: 'throwaway', filePaths: [path] });
          expect(res.status).toBe(answer === 'deny' ? 403 : 200);
        }
        const use = {
          request: 'file.read',
          subject: { computer: 'd1', path: file },
        };
        expect(t.uses()).toEqual([[use], [use]]);
        expect(t.ran).toEqual(answer === 'deny' ? [] : Array(2).fill(`upload ${file}`));
        await app!.close();
        daemon!.shutdown();
        rmSync(t.folder, { recursive: true });
      }
    } finally {
      rmSync(elsewhere, { recursive: true });
    }
  },
);

it('sends a file of the chat’s own without asking, and none that is missing', async () => {
  const t = await setup({ answer: 'deny' });
  const file = join(t.folder, 'cv.txt');
  writeFileSync(file, 'mine');
  expect((await t.call('upload', { tabId: 'throwaway', filePaths: [file] })).status).toBe(200);
  expect(await t.call('upload', { tabId: 'throwaway', filePaths: [`${file}x`] })).toMatchObject({
    status: 404,
    body: { error: 'upload_file_not_found' },
  });
  expect(t.ran).toEqual([`upload ${file}`]);
});

/** A body for every browser route, on the tab of a site the person is signed in to. */
const TAB = { tabId: 't' };
const BROWSER: Record<string, object> = {
  open: { url: `${A}/` },
  read: TAB,
  click: { ...TAB, ref: 'x' },
  handoff: { ...TAB, reason: 'r' },
  mouse: { ...TAB, action: 'move', x: 1, y: 1 },
  key: { ...TAB, keys: ['a'] },
  type: { ...TAB, ref: 'x', text: 'a' },
  fill_form: { ...TAB, fields: [{ ref: 'x', value: 'a' }] },
  select: { ...TAB, ref: 'x', value: 'a' },
  upload: { ...TAB, filePaths: ['/nowhere'] },
  screenshot: TAB,
  close: TAB,
  navigate: { ...TAB, action: 'goto', url: `${A}/` },
  switch_tab: TAB,
  wait: { ...TAB, ms: 100 },
  interact: { ...TAB, action: 'hover', ref: 'x' },
  dialog: TAB,
  downloads: TAB,
  state: { ...TAB, action: 'get' },
  eval: { ...TAB, expression: '1' },
  console: TAB,
  network: TAB,
  viewport: { ...TAB, reset: true },
};

/** These reach the host's real browser service, which this test has no stand-in for: their Allow is not run here. */
const ON_THE_REAL_SERVICE = ['mouse', 'key'];

/** What is not the signed-in browser's: closing a tab uses no site, and a sign-in copy is asked as an account's. */
const NOT_THE_BROWSER = ['close', 'state'];

describe('what an agent may do in the signed-in browser follows the setting for it', () => {
  it('has a body for every browser route, so one added is not missed', () => {
    const routes = (Object.values(control) as Array<{ path?: string; method?: string }>)
      .filter((r) => r.method === 'POST' && r.path?.startsWith('/internal/browser/'))
      .map((r) => r.path!.replace('/internal/browser/', ''))
      .sort();
    expect(Object.keys(BROWSER).sort()).toEqual(routes);
    expect(REQUEST_IDS.filter((id) => REQUESTS[id].group === 'browser')).toEqual(['browser.use']);
  });

  describe.each(Object.entries(BROWSER).filter(([route]) => !NOT_THE_BROWSER.includes(route)))(
    '%s',
    (route, body) => {
      it('is refused when the setting is Off', async () => {
        const t = await setup({ restricted: false, settings: { browser: 'off' } });
        const res = await t.call(route, body);
        expect([res.status, res.body.error]).toEqual([403, 'sensitive_off']);
        expect(t.ran).toEqual([]);
      });

      it('is asked about the site when the setting is Ask, and is not run if the person says no', async () => {
        const t = await setup({ restricted: false, answer: 'deny', settings: { browser: 'ask' } });
        expect((await t.call(route, body)).status).toBe(403);
        expect(t.asked().map((s) => s.site)).toEqual([A]);
        expect(t.ran).toEqual([]);
      });

      it.skipIf(ON_THE_REAL_SERVICE.includes(route))(
        'is let through when the setting is Allow',
        async () => {
          const t = await setup({ restricted: false, settings: { browser: 'allow' } });
          const res = await t.call(route, body);
          expect(['sensitive_off', 'approval_denied']).not.toContain(res.body.error);
        },
      );
    },
  );
});
