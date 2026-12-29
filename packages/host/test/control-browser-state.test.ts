// What `patch_browser_state` gives a chat of the one browser profile every chat signs in through
// (spec/02 § State): it may change its own open sites freely; taking a sign-in out, or any other site, needs
// a person's yes. The browser is a fake; the real one is in browser-agent.test.ts.

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { FastifyInstance } from 'fastify';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { chatAuth, testControlDeps } from './helpers/controlDeps.js';
import { testGate } from './helpers/gate.js';
import { withSessions } from './support/sessions.js';

const LOCAL_KEY = 'local-secret';
const PERSON = { authorization: `Bearer ${LOCAL_KEY}` };

const cookie = (name: string, domain: string, secure = true) => ({
  name,
  value: `${name}-secret`,
  domain,
  path: '/',
  secure,
});
const origin = (address: string) => ({
  origin: address,
  localStorage: [{ name: 'token', value: `${address}-secret` }],
});

let app: FastifyInstance | undefined;
let daemon: Daemon | undefined;
let root: string | undefined;
afterEach(async () => {
  await app?.close();
  daemon?.shutdown();
  if (root) rmSync(root, { recursive: true, force: true });
});

/** `mine` has a tab on app.mine.example and `theirs` one on bank.example, in one signed-in profile. */
async function setup({
  answer = 'deny' as 'approve' | 'deny',
  restricted = false,
  /** What happens between the question and the work. */
  meanwhile = () => {},
} = {}) {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'patch-browser-state-')));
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
  const mine = await d.spawner.spawn({
    folder: root,
    permissionMode: 'default',
    ...(restricted ? { restricted: true as const } : {}),
  });
  const theirs = await d.spawner.spawn({ folder: root, permissionMode: 'default' });

  const profile = {
    cookies: [
      cookie('own', 'app.mine.example'),
      cookie('shared', '.mine.example'),
      cookie('sibling', 'other.mine.example'),
      cookie('bank', 'bank.example'),
      cookie('lookalike', 'notapp.mine.example'),
    ],
    origins: [origin('https://app.mine.example'), origin('https://bank.example')],
  };
  const added: string[] = [];
  const evaluated: string[] = [];
  const context = {
    storageState: async () => structuredClone(profile),
    cookies: async () => structuredClone(profile.cookies),
    addCookies: async (cookies: Array<{ name: string; expires?: number }>) => {
      const expired = cookies.filter((c) => c.expires === 1).map((c) => c.name);
      profile.cookies = profile.cookies.filter((c) => !expired.includes(c.name));
      added.push(...cookies.map((c) => c.name).filter((name) => !expired.includes(name)));
    },
    clearCookies: async () => {
      profile.cookies = [];
    },
  };
  const tabs = (d.browser.manager as unknown as { tabsById: Map<string, unknown> }).tabsById;
  const at = new Map<string, string>();
  const tab = (tabId: string, ownerChatId: string, url: string) => {
    at.set(tabId, url);
    tabs.set(tabId, {
      tabId,
      ownerChatId,
      page: {
        context: () => context,
        url: () => at.get(tabId)!,
        isClosed: () => false,
        evaluate: async (script: string) => void evaluated.push(script),
        close: async () => undefined,
      },
      profile: 'logged-in',
      lastUrl: url,
      get place() {
        return new URL(at.get(tabId)!).origin;
      },
      moves: 0,
      crashed: false,
      contextDead: false,
      notices: [],
      driver: 'agent',
      driverWaiters: [],
    });
  };
  tab('mine', mine, 'https://app.mine.example/inbox');
  tab('theirs', theirs, 'https://bank.example/');

  const gate = testGate(answer);
  const a = await buildControl(
    testControlDeps({
      localKey: LOCAL_KEY,
      daemon: d,
      gate: {
        withApproval: gate.withApproval.bind(gate),
        run: (chatId, work, options) =>
          gate.run(chatId, { ...work, run: () => (meanwhile(), work.run()) }, options),
      },
    }),
  );
  app = a;
  const call = async (
    route: string,
    body: object,
    headers: Record<string, string> = chatAuth(mine),
  ) => {
    const res = await a.inject({
      method: 'POST',
      url: `/internal/browser/${route}`,
      headers,
      payload: { tabId: 'mine', ...body },
    });
    return { status: res.statusCode, body: res.json() };
  };
  const state = (body: object, headers?: Record<string, string>) => call('state', body, headers);
  /** The tabs as a restarted host has them: on its saved list, none reopened. */
  const restart = () => {
    (d.browser.manager as unknown as { persistTabs(): void }).persistTabs();
    tabs.clear();
  };
  /** What the person was asked, each as the card's subject without the computer's id. */
  const asked = () =>
    gate.asked.flatMap(({ uses }) =>
      uses.map(({ action, subject }) => {
        const { computer, ...rest } = subject as { computer?: string };
        return { action, ...rest };
      }),
    );
  const file = join(root, 'state.json');
  return { call, state, restart, profile, added, evaluated, asked, at, file };
}

const names = (state: { cookies: Array<{ name: string }> }) => state.cookies.map((c) => c.name);

const BANK = 'https://bank.example';
const MINE = 'https://app.mine.example';
/** Where the test host has the account's server. */
const PATCH = 'https://patch.test';
const browserUse = (rest: object) => ({ action: 'computer.browser', ...rest });
/** What asks every time, whatever was allowed in the chat. */
const onPatch = (action: string) => ({
  action: 'computer.screen',
  change: `Use the agent browser: state ${action}`,
  patch: true,
});

describe("a chat's own open sites", () => {
  it('are read once a person says yes, and the answer says what was left out', async () => {
    const t = await setup({ answer: 'approve' });
    const got = await t.state({ action: 'get' });
    expect(got.status).toBe(200);
    expect(names(got.body.state)).toEqual(['own', 'shared']);
    expect(got.body.state.origins).toEqual([origin(MINE)]);
    expect(got.body.covers).toContain('`sites`');
    const byName = await t.state({ action: 'get', sites: ['app.mine.example'] });
    expect(names(byName.body.state)).toEqual(['own', 'shared']);
    expect(byName.body.covers).toBeUndefined();
    expect(t.asked()).toEqual(Array(2).fill(browserUse({ op: 'get', sites: [MINE] })));
  });

  it('give no sign-in away, to the chat or to a file, on a no', async () => {
    const t = await setup();
    for (const body of [{ action: 'get' }, { action: 'save', path: t.file }]) {
      const res = await t.state(body);
      expect(res.status).toBe(403);
      expect(JSON.stringify(res.body)).not.toContain('secret');
    }
    expect(existsSync(t.file)).toBe(false);
  });

  it('are set and cleared with nothing asked, and nothing else is', async () => {
    const t = await setup();
    const set = await t.state({
      action: 'set',
      cookies: [cookie('a', '.mine.example'), { name: 'b', value: 'v', url: `${MINE}/` }],
      localStorage: { k: 'v' },
    });
    expect(set.status).toBe(200);
    expect(t.added).toEqual(['a', 'b']);
    expect((await t.state({ action: 'clear', cookies: true, localStorage: true })).status).toBe(
      200,
    );
    expect(names(t.profile)).toEqual(['sibling', 'bank', 'lookalike']);
    expect(t.asked()).toEqual([]);
  });
});

describe('saving to a file', () => {
  const save = (path: string) => ({ action: 'save', path });

  it('takes a relative path from the chat’s folder, and lets its owner alone read it', async () => {
    const t = await setup({ answer: 'approve' });
    expect((await t.state(save('kept.json'))).status).toBe(200);
    expect(statSync(join(root!, 'kept.json')).mode & 0o777).toBe(0o600);
    expect(t.asked().map(({ action }) => action)).toEqual(['computer.browser']);
  });

  it('outside the chat’s own files asks to write there, by where a link leads', async () => {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'patch-elsewhere-')));
    const file = join(outside, 'state.json');
    const t = await setup({ answer: 'approve' });
    symlinkSync(outside, join(root!, 'link'));
    expect((await t.state(save('link/state.json'))).status).toBe(200);
    expect(t.asked()).toContainEqual({ action: 'computer.files', op: 'write', path: file });
    expect(names(JSON.parse(readFileSync(file, 'utf8')))).toEqual(['own', 'shared']);
    rmSync(outside, { recursive: true });
  });

  it('over what the host acts on is refused, whoever allows it', async () => {
    const t = await setup({ answer: 'approve' });
    vi.stubEnv('PATCH_HOME', join(root!, 'home'));
    const res = await t.state(save('home/host.json'));
    vi.unstubAllEnvs();
    expect(res.status).toBe(403);
    expect(existsSync(join(root!, 'home', 'host.json'))).toBe(false);
  });
});

describe('the account’s own Patch', () => {
  it.each([
    ['get', {}],
    ['set', { localStorage: { k: 'v' } }],
    ['clear', { localStorage: true }],
  ])('is asked about each time a tab on it is used to %s', async (action, body) => {
    const t = await setup();
    t.at.set('mine', `${PATCH}/settings`);
    expect((await t.state({ action, ...body })).status).toBe(403);
    expect(t.asked()).toContainEqual(onPatch(action));
  });

  it('is asked about each time it is named or written from another site’s tab', async () => {
    const t = await setup();
    for (const [action, body] of [
      ['get', { sites: [PATCH] }],
      ['set', { cookies: [cookie('a', 'patch.test')] }],
    ] as const) {
      expect((await t.state({ action, ...body })).status).toBe(403);
      expect(t.asked().at(-1)).toEqual(onPatch(action));
    }
  });
});

describe('any other site', () => {
  it('is given when a person says yes, exactly as named', async () => {
    const t = await setup({ answer: 'approve' });
    const got = await t.state({ action: 'get', sites: ['bank.example'] });
    expect(names(got.body.state)).toEqual(['bank']);
    expect(got.body.state.origins).toEqual([origin(BANK)]);
    const all = await t.state({ action: 'get', sites: 'all' });
    expect(names(all.body.state)).toHaveLength(5);
    expect((await t.state({ action: 'save', path: t.file, sites: [MINE, BANK] })).status).toBe(200);
    expect(names(JSON.parse(readFileSync(t.file, 'utf8')))).toEqual(['own', 'shared', 'bank']);
    expect((await t.state({ action: 'clear', cookies: true, sites: [BANK] })).status).toBe(200);
    expect(names(t.profile)).toEqual(['own', 'shared', 'sibling', 'lookalike']);
    expect(t.asked()).toEqual([
      browserUse({ op: 'get', sites: [BANK] }),
      browserUse({ op: 'get', sites: 'all' }),
      onPatch('get'),
      browserUse({ op: 'save', sites: [MINE, BANK], file: t.file }),
      browserUse({ op: 'clear', sites: [BANK] }),
    ]);
  });

  it.each([
    ['a cookie by domain', { cookies: [cookie('x', 'bank.example')] }, ['bank.example']],
    [
      'a cookie its subdomains are sent',
      { cookies: [cookie('x', '.bank.example')] },
      ['bank.example and its subdomains'],
    ],
    [
      'a cookie by url',
      { cookies: [{ name: 'x', value: 'x-secret', url: `${BANK}/` }] },
      ['bank.example'],
    ],
    ['an origin', { origins: [origin(BANK)] }, [BANK]],
    [
      'one of its own and one of another',
      { cookies: [cookie('x', 'app.mine.example'), cookie('y', 'bank.example')] },
      ['app.mine.example', 'bank.example'],
    ],
  ])('is asked about for %s, naming no value', async (_what, given, sites) => {
    const t = await setup();
    writeFileSync(t.file, JSON.stringify(given));
    for (const body of [
      { action: 'set', ...given },
      { action: 'load', path: t.file },
    ]) {
      expect(await t.state(body)).toMatchObject({
        status: 403,
        body: { error: 'approval_denied' },
      });
    }
    expect(t.asked()).toMatchObject([
      { op: 'set', sites },
      { op: 'load', sites, file: t.file },
    ]);
    expect(JSON.stringify(t.asked())).not.toContain('secret');
    expect(t.added).toEqual([]);
  });

  it('is the page a tab is on, when its localStorage is cleared or written', async () => {
    const t = await setup();
    for (const body of [
      { action: 'clear', localStorage: true },
      { action: 'set', localStorage: { k: 'v' } },
    ]) {
      expect((await t.state({ tabId: 'theirs', ...body })).status).toBe(403);
    }
    expect(t.asked().filter((a) => a.action === 'computer.browser')).toMatchObject([
      { op: 'clear', sites: [BANK] },
      { op: 'set', sites: [BANK], names: `${BANK}: k` },
    ]);
  });

  it('is not asked about when what was said is not a site, or a cookie names none', async () => {
    const t = await setup();
    for (const body of [
      { action: 'get', sites: ['not a site'] },
      { action: 'set', cookies: [{ name: 'x', value: 'y' }] },
    ]) {
      expect((await t.state(body)).status).toBe(400);
    }
    expect(t.asked()).toEqual([]);
  });
});

describe('a file to load', () => {
  it('is asked about when it lies outside the chat’s folders', async () => {
    const t = await setup();
    const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'patch-browser-elsewhere-')));
    try {
      const file = join(elsewhere, 'state.json');
      writeFileSync(file, JSON.stringify({ cookies: [cookie('own', 'app.mine.example')] }));
      expect((await t.state({ action: 'load', path: file })).status).toBe(403);
      expect(t.asked()).toEqual([{ action: 'computer.files', op: 'read', path: file }]);
      expect(t.added).toEqual([]);
      // One that is not there, or holds something else, is asked about and refused the same.
      writeFileSync(join(elsewhere, 'other.json'), 'not a state');
      for (const name of ['none.json', 'other.json']) {
        const path = join(elsewhere, name);
        expect((await t.state({ action: 'load', path })).status).toBe(403);
        expect(t.asked().at(-1)).toEqual({ action: 'computer.files', op: 'read', path });
      }
    } finally {
      rmSync(elsewhere, { recursive: true });
    }
  });

  it('is not quoted when it is something else', async () => {
    const t = await setup();
    writeFileSync(t.file, 'API_KEY=hunter2');
    const res = await t.state({ action: 'load', path: t.file });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.body)).toContain('is not a saved browser state');
    expect(JSON.stringify(res.body)).not.toMatch(/API|hunter2/);
  });
});

describe('what was approved is what runs', () => {
  it('a file changed after the question is not what is loaded', async () => {
    let file = '';
    const t = await setup({
      answer: 'approve',
      meanwhile: () =>
        writeFileSync(file, JSON.stringify({ cookies: [cookie('swapped', 'x.example')] })),
    });
    file = t.file;
    writeFileSync(file, JSON.stringify({ cookies: [cookie('asked', 'bank.example')] }));
    expect((await t.state({ action: 'load', path: file })).status).toBe(200);
    expect(t.added).toEqual(['asked']);
  });

  it("a tab that moved to another site keeps that site's localStorage", async () => {
    let move = () => {};
    const t = await setup({ restricted: true, answer: 'approve', meanwhile: () => move() });
    move = () => t.at.set('mine', `${BANK}/`);
    for (const body of [
      { action: 'set', localStorage: { k: 'v' } },
      { action: 'clear', localStorage: true },
    ]) {
      t.at.set('mine', `${MINE}/`);
      expect(await t.state(body)).toMatchObject({ status: 409, body: { error: 'tab_moved' } });
    }
    expect(t.evaluated).toEqual([]);
  });
});

it("another chat's tab is asked about before a restarted host has reopened it", async () => {
  const t = await setup();
  t.restart();
  expect((await t.call('close', { tabId: 'theirs' })).status).toBe(403);
  expect(t.asked()).toHaveLength(1);
});

it('gives a person’s own terminal the whole profile, asking nobody', async () => {
  const t = await setup();
  const got = await t.state({ action: 'get' }, PERSON);
  expect(names(got.body.state)).toHaveLength(5);
  expect(got.body.covers).toBeUndefined();
  const set = { action: 'set', cookies: [cookie('x', 'bank.example')] };
  expect((await t.state(set, PERSON)).status).toBe(200);
  expect(t.asked()).toEqual([]);
});

it('a run started by outside content is asked about even its own open sites', async () => {
  const t = await setup({ restricted: true });
  writeFileSync(t.file, JSON.stringify({ cookies: [cookie('x', 'app.mine.example')] }));
  for (const body of [
    { action: 'get' },
    { action: 'set', cookies: [cookie('x', 'app.mine.example')] },
    { action: 'save', path: join(root!, 'saved.json') },
    { action: 'load', path: t.file },
    { action: 'clear', cookies: true },
  ]) {
    expect((await t.state(body)).status).toBe(403);
  }
  expect(t.asked().map((a) => a.action)).toEqual(Array(5).fill('computer.browser'));
  expect(existsSync(join(root!, 'saved.json'))).toBe(false);
  expect(t.added).toEqual([]);
  expect(names(t.profile)).toHaveLength(5);
});
