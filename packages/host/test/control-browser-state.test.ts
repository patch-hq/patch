// What `patch_browser_state` gives a chat of the one browser profile every chat signs in through
// (spec/02 § State): the whole of it only where agents may reach other chats, and none of it to a
// run started by outside content. The browser is a fake; the real one is in browser-agent.test.ts.

import { afterEach, describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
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
async function setup({ agentsControlChats = false, restricted = false } = {}) {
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
    agentsControlChats: () => agentsControlChats,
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
  const tab = (tabId: string, ownerChatId: string, url: string) =>
    tabs.set(tabId, {
      tabId,
      ownerChatId,
      page: {
        context: () => context,
        url: () => url,
        isClosed: () => false,
        evaluate: async () => undefined,
        close: async () => undefined,
      },
      profile: 'logged-in',
      lastUrl: url,
      crashed: false,
      contextDead: false,
      notices: [],
      driver: 'agent',
      driverWaiters: [],
    });
  tab('mine', mine, 'https://app.mine.example/inbox');
  tab('theirs', theirs, 'https://bank.example/');

  const a = await buildControl(testControlDeps({ localKey: LOCAL_KEY, daemon: d }));
  app = a;
  const state = async (body: object, headers: Record<string, string> = chatAuth(mine)) => {
    const res = await a.inject({
      method: 'POST',
      url: '/internal/browser/state',
      headers,
      payload: { tabId: 'mine', ...body },
    });
    return { status: res.statusCode, body: res.json() };
  };
  return { state, profile, added, file: join(root, 'state.json') };
}

const names = (state: { cookies: Array<{ name: string }> }) => state.cookies.map((c) => c.name);

describe('patch_browser_state while agents may not reach other chats', () => {
  it('gets only the sign-ins of the sites the chat has open', async () => {
    const t = await setup();
    const got = await t.state({ action: 'get' });
    expect(got.status).toBe(200);
    expect(names(got.body.state)).toEqual(['own', 'shared']);
    expect(got.body.state.origins).toEqual([origin('https://app.mine.example')]);
    expect(got.body.covers).toContain('only the sites');
    const asked = await t.state({ action: 'get', domain: 'bank.example' });
    expect(asked.body.state).toEqual({ cookies: [], origins: [] });
  });

  it('saves only those too', async () => {
    const t = await setup();
    expect((await t.state({ action: 'save', path: t.file })).status).toBe(200);
    expect(names(JSON.parse(readFileSync(t.file, 'utf8')))).toEqual(['own', 'shared']);
  });

  it.each([
    ['a cookie by domain', { cookies: [cookie('x', 'bank.example')] }],
    ['a cookie by url', { cookies: [{ name: 'x', value: 'y', url: 'https://bank.example/' }] }],
    ['a cookie naming no site', { cookies: [{ name: 'x', value: 'y' }] }],
    ['an origin', { origins: [origin('https://bank.example')] }],
    ['one of each', { cookies: [cookie('x', 'app.mine.example'), cookie('y', 'bank.example')] }],
  ])('refuses to set or load %s of a site it has no tab on', async (_what, given) => {
    const t = await setup();
    writeFileSync(t.file, JSON.stringify(given));
    for (const body of [
      { action: 'set', ...given },
      { action: 'load', path: t.file },
    ]) {
      const res = await t.state(body);
      expect(res).toMatchObject({ status: 403, body: { error: 'agents_control_chats_off' } });
    }
    expect(t.added).toEqual([]);
  });

  it('sets the sign-in of a site it has open', async () => {
    const t = await setup();
    const res = await t.state({
      action: 'set',
      cookies: [
        cookie('a', '.mine.example'),
        { name: 'b', value: 'v', url: 'https://app.mine.example/' },
      ],
      localStorage: { k: 'v' },
    });
    expect(res.status).toBe(200);
    expect(t.added).toEqual(['a', 'b']);
  });

  it('clears only the cookies of the sites it has open', async () => {
    const t = await setup();
    expect((await t.state({ action: 'clear', cookies: true })).status).toBe(200);
    expect(names(t.profile)).toEqual(['sibling', 'bank', 'lookalike']);
  });

  it('gives a person’s own terminal the whole profile', async () => {
    const t = await setup();
    const got = await t.state({ action: 'get' }, PERSON);
    expect(names(got.body.state)).toHaveLength(5);
    expect(got.body.covers).toBeUndefined();
  });
});

it('patch_browser_state covers the whole profile once agents may reach other chats', async () => {
  const t = await setup({ agentsControlChats: true });
  expect(names((await t.state({ action: 'get' })).body.state)).toHaveLength(5);
  const set = await t.state({ action: 'set', cookies: [cookie('x', 'bank.example')] });
  expect(set.status).toBe(200);
});

it.each([false, true])(
  'patch_browser_state is refused to a restricted run (agents may reach other chats: %s)',
  async (agentsControlChats) => {
    const t = await setup({ restricted: true, agentsControlChats });
    for (const body of [
      { action: 'get' },
      { action: 'set', cookies: [cookie('x', 'app.mine.example')] },
      { action: 'save', path: t.file },
      { action: 'load', path: t.file },
      { action: 'clear', cookies: true },
    ]) {
      expect(await t.state(body)).toMatchObject({
        status: 403,
        body: { error: 'restricted_run' },
      });
    }
    expect(existsSync(t.file)).toBe(false);
    expect(t.added).toEqual([]);
    expect(names(t.profile)).toHaveLength(5);
  },
);
