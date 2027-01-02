// What a restricted turn reaches through this host's tools (spec/08 § Outside content): the screen, what a person
// has around them, and the calls of whatever it left running.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import { patchToolId, type PanelSource, type ScreenMode } from '@patch/wire';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachmentsDirFor } from '../src/chatMove.js';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { MemoryJobsStore } from '../src/jobs-interface.js';
import { FolderTrust, withFolderTrust } from '../src/folderTrust.js';
import { reachesHostKeys } from '../src/keyGuard.js';
import { createMetaStore, patchHomeOf } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { ScreenPatchError, type InputGuard, type ScreenDriver } from '../src/screen/driver.js';
import type { SdkRunOptions } from '../src/sdkBackend.js';
import { chatInputToSendOptions } from '../src/sendOptions.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { testChatToken, testControlDeps } from './helpers/controlDeps.js';
import { stopCard } from './helpers/accessCard.js';
import { REQUESTS, REQUEST_IDS } from '@patch/wire/access';
import { testGate } from './helpers/gate.js';
import { withSessions } from './support/sessions.js';

let app: FastifyInstance | undefined;
let daemon: Daemon | undefined;
afterEach(async () => {
  await app?.close();
  daemon?.shutdown();
});

interface Setup {
  mode?: ScreenMode;
  person?: 'approve' | 'deny';
  settings?: Partial<Record<string, 'off' | 'ask' | 'allow'>>;
}

async function setup({ mode = 'enabled', person = 'approve', settings }: Setup = {}) {
  const did: string[] = [];
  const typing = { before: (): void => undefined };
  /** Whether input would reach the Patch app: as the call is judged, and as it is sent. */
  const patch = { judged: false, sent: false };
  const send = (what: string, guard: Pick<InputGuard, 'patch'>): void => {
    if (patch.sent && !guard.patch) throw new ScreenPatchError();
    did.push(what);
  };
  const input = (what: string, guard: InputGuard) => async () => send(what, guard);
  const driver: ScreenDriver = {
    probe: async () => ({
      reach: 'full',
      apps: [{ name: 'Notes', pid: 1, windows: 1, front: true }],
    }),
    open: async () => void did.push('open'),
    look: async () => ({
      app: 'Notes',
      elements: [{ ref: 'r1', role: 'button', name: 'Send', depth: 0 }],
      truncated: false,
    }),
    reachesPatch: async () => patch.judged,
    act: async (ref, _action, _value, guard) => {
      send(`act ${ref}`, guard);
      return { ref, role: 'button', depth: 0 };
    },
    screenshot: async () => ({
      png: Buffer.from('png'),
      width: 800,
      height: 500,
      screenWidth: 800,
      screenHeight: 500,
    }),
    pointer: async (req, guard) => guard.input(input(req.action, guard)),
    keys: async (keys, guard) => {
      for (const key of keys) await guard.input(input(key, guard));
    },
    type: async (text, guard) => {
      for (const char of text) {
        typing.before();
        await guard.input(input(char, guard));
      }
    },
    personLastSeenAt: async () => 0,
    showSession: async () => undefined,
    onPerson: () => undefined,
    openPermissionSettings: async () => undefined,
    requestPermission: async () => undefined,
    forget: () => undefined,
    close: () => undefined,
  };
  const started: SdkRunOptions[] = [];
  /** What a restricted process does as it runs. */
  const outside = { does: (): void => undefined };
  const backend = withSessions(createMockSdkBackend());
  const openChatSession = backend.openChatSession.bind(backend);
  backend.openChatSession = (opts) => {
    started.push(opts);
    if (opts.patchHomeOnly !== undefined) outside.does();
    return openChatSession(opts);
  };
  const logger = pino({ level: 'silent' });
  const metaStore = createMetaStore(mkdtempSync(join(tmpdir(), 'patch-restricted-home-')));
  const folderTrust = new FolderTrust(patchHomeOf(metaStore), logger);
  let id = 0;
  const d = (daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    folderTrust,
    sdkBackend: withFolderTrust(backend, folderTrust),
    ...withAvailability(fakeAccountService()),
    emit: () => undefined,
    logger,
    generateChatId: () => `chat-${++id}`,
    chatToken: testChatToken,
    screen: { driver, mode: () => mode, setMode: () => undefined, experimental: () => true },
  }));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-restricted-')));
  const chatId = await d.spawner.spawn({ folder, permissionMode: 'bypassPermissions' });
  const gate = testGate(person, [], settings);
  const sent: string[] = [];
  const posted: unknown[] = [];
  const heldTo: boolean[] = [];
  app = await buildControl(
    testControlDeps({
      daemon: d,
      jobs: new MemoryJobsStore(),
      gate: {
        ...gate,
        run: (chat, work, options) => {
          heldTo.push(d.permissionMode.restrictedNow(chat));
          return gate.run(chat, work, options);
        },
      },
      experimentalPhoneControl: () => true,
      timers: async ({ action }) => {
        sent.push(`timers ${action}`);
        return 'ok';
      },
      screens: async ({ action }) => {
        sent.push(`screens ${action}`);
        return 'ok';
      },
      serverApi: async (req) => {
        if (req.path === '/api/app-items/post') posted.push(req.body);
        return { status: 200, body: { id: 'v1', title: 'T' } };
      },
      padRequest: async () => ({ id: 'p1', name: 'P' }),
      emitWire: (e) => void sent.push(e.type),
      chatTokenFor: (chat, restricted) => d.chatTokenFor(chat, restricted),
    }),
  );
  const own = d.chatTokenFor(chatId, false)!;
  const call = async (url: string, payload: object, token = own) => {
    const res = await app!.inject({
      method: 'POST',
      url,
      headers: { authorization: `Bearer ${token}` },
      payload,
    });
    return { status: res.statusCode, body: res.json<{ error?: string; taskId?: string }>() };
  };
  const restrict = (on: boolean): void => {
    const state = d.chatState.require(chatId);
    if (on) state.restricted = true;
    else delete state.restricted;
  };
  return {
    d,
    chatId,
    call,
    did,
    typing,
    patch,
    sent,
    posted,
    heldTo,
    restrict,
    started,
    outside,
    own,
    asked: gate.asked,
    /** What something a restricted turn left running holds. */
    left: d.chatTokenFor(chatId, true)!,
  };
}

const TYPE = { text: 'ab\n' };

const READS = [
  ['look', {}],
  ['screenshot', {}],
] as const;
const INPUTS = [
  ['open', { app: 'Patch' }],
  ['open', { url: 'https://a.example' }],
  ['act', { ref: 'r1', action: 'press' }],
  ['mouse', { action: 'click', x: 1, y: 1 }],
  ['keys', { keys: ['enter'] }],
  ['type', TYPE],
] as const;

describe('the screen, under a restricted turn', () => {
  it.each(['enabled', 'ask', 'ask-when-in-use'] as const)(
    'asks about each call, in its own words, with the computer on %s',
    async (mode) => {
      const t = await setup({ mode });
      t.restrict(true);
      const raised = vi.spyOn(t.d.permissions, 'request');
      for (const [path, body] of [
        ['open', { url: 'https://x.example/a' }],
        ['look', {}],
        ['act', { ref: 'r1', action: 'press' }],
        ['act', { ref: 'r9', action: 'press' }],
        ['screenshot', {}],
        ['mouse', { action: 'click', x: 10, y: 20 }],
        ['keys', { keys: ['cmd+a', 'enter'] }],
        ['type', TYPE],
        ['type', TYPE],
      ] as const) {
        expect((await t.call(`/internal/screen/${path}`, body)).status).toBe(200);
      }
      expect(t.asked.map(({ uses }) => uses)).toEqual(
        [
          'Open "https://x.example/a"',
          'Read everything in the app in front',
          'Press the button "Send" in "Notes"',
          'Press the control "r9", which it has not read',
          'Take a picture of the screen',
          'Click at 10, 20 in its last picture of the screen',
          'Press "cmd+a", then "enter"',
          'Type "ab\\n"',
          'Type "ab\\n"',
        ].map((change) => [{ request: 'screen.use', subject: { computer: 'd1', change } }]),
      );
      // The computer's own card, which a spoken yes answers and which covers later calls, is not used.
      expect(raised).not.toHaveBeenCalled();
      expect(t.d.screen.session.active()).toBeUndefined();
    },
  );

  it('asks a chat the person allowed before, and allows it nothing more for later', async () => {
    const t = await setup({ mode: 'ask' });
    const raised = vi
      .spyOn(t.d.permissions, 'request')
      .mockResolvedValue({ approve: true, by: 'user' });
    await t.call('/internal/screen/type', TYPE);
    t.restrict(true);
    await t.call('/internal/screen/type', TYPE);
    expect(t.asked).toHaveLength(1);
    t.d.screen.setMode('ask');
    await t.call('/internal/screen/type', TYPE);
    t.restrict(false);
    await t.call('/internal/screen/type', TYPE);
    expect(raised).toHaveBeenCalledTimes(2);
    expect(t.asked).toHaveLength(2);
  });

  it('touches nothing when the person says no', async () => {
    const t = await setup({ person: 'deny' });
    t.restrict(true);
    expect((await t.call('/internal/screen/type', TYPE)).status).toBe(403);
    expect(t.did).toEqual([]);
  });

  it('is refused unasked while the computer is Disabled', async () => {
    const t = await setup({ mode: 'disabled' });
    t.restrict(true);
    const { status, body } = await t.call('/internal/screen/type', TYPE);
    expect([status, body.error]).toEqual([403, 'screen_disabled']);
    expect(t.asked).toEqual([]);
  });

  it('cannot reach a card that waits for an answer, in this chat or another', async () => {
    const t = await setup();
    t.restrict(true);
    const other = await t.d.spawner.spawn({ folder: tmpdir() });
    await t.call('/internal/screen/screenshot', {});
    t.d.permissions.raise(other, { requestId: 'card', tool: 'Bash', args: { command: 'x' } });
    for (const [path, body] of INPUTS) {
      const res = await t.call(`/internal/screen/${path}`, body);
      expect([res.status, res.body.error]).toEqual([409, 'screen_card_waiting']);
    }
    expect(t.did).toEqual([]);
    t.d.permissions.respond({ requestId: 'card', decision: 'deny' });
    expect((await t.call('/internal/screen/type', TYPE)).status).toBe(200);
  });

  it('stops at a card that opens while it types', async () => {
    const t = await setup();
    t.restrict(true);
    t.typing.before = () => {
      if (t.did.length === 1) {
        t.d.permissions.raise(t.chatId, { requestId: 'card', tool: 'Bash', args: {} });
      }
    };
    expect((await t.call('/internal/screen/type', TYPE)).status).toBe(409);
    expect(t.did).toEqual(['a']);
  });

  it('is held to the mode alone in an ordinary turn', async () => {
    const t = await setup();
    expect((await t.call('/internal/screen/type', TYPE)).status).toBe(200);
    expect(t.asked).toEqual([]);
  });
});

describe('the screen, under an ordinary turn', () => {
  const sensitive = stopCard;

  it('reads but sends no input while a sensitive card waits, in this chat or another', async () => {
    const t = await setup();
    const other = await t.d.spawner.spawn({ folder: tmpdir() });
    for (const chat of [t.chatId, other]) {
      void t.d.permissions.ask(chat, 'card', { access: sensitive });
      for (const [path, body] of READS) {
        expect((await t.call(`/internal/screen/${path}`, body)).status, path).toBe(200);
      }
      for (const [path, body] of INPUTS) {
        const res = await t.call(`/internal/screen/${path}`, body);
        expect([path, res.status, res.body.error]).toEqual([path, 409, 'screen_card_waiting']);
      }
      expect(t.did).toEqual([]);
      t.d.permissions.respond({ requestId: 'card', decision: 'deny' });
    }
    expect((await t.call('/internal/screen/type', TYPE)).status).toBe(200);
    expect(t.asked).toEqual([]);
  });

  it('stops at a sensitive card its own chat raises while it types', async () => {
    const t = await setup();
    t.typing.before = () => {
      if (t.did.length === 1) void t.d.permissions.ask(t.chatId, 'card', { access: sensitive });
    };
    const { status, body } = await t.call('/internal/screen/type', TYPE);
    expect([status, body.error]).toEqual([409, 'screen_card_waiting']);
    expect(t.did).toEqual(['a']);
  });

  it('goes on while an ordinary tool card or a question waits', async () => {
    const t = await setup();
    for (const tool of ['Bash', 'AskUserQuestion']) {
      t.d.permissions.raise(t.chatId, { requestId: tool, tool, args: {} });
    }
    expect(t.d.permissions.requestsFor(t.chatId)).toHaveLength(2);
    expect((await t.call('/internal/screen/type', TYPE)).status).toBe(200);
  });
});

describe('the TV’s bedtime', () => {
  const change = { action: 'tv_limits', bedtimeStart: '21:00' };

  it('is read unasked in an ordinary turn, and changed once a person allows it', async () => {
    const t = await setup();
    expect((await t.call('/internal/screens', { action: 'tv_limits' })).status).toBe(200);
    expect(t.asked).toEqual([]);
    for (const body of [change, { action: 'tv_limits', bedtimeEnd: '07:00' }]) {
      expect((await t.call('/internal/screens', body)).status).toBe(200);
    }
    expect(t.asked.map(({ uses }) => uses)).toEqual(
      [
        { screen: 'TV', shows: expect.stringContaining('Bedtime from 21:00') },
        { screen: 'TV', shows: 'Move its bedtime' },
      ].map((subject) => [{ request: 'device.show', subject }]),
    );
  });

  it('stays as it is when the person says no', async () => {
    const t = await setup({ person: 'deny' });
    expect((await t.call('/internal/screens', change)).status).toBe(403);
    expect(t.sent).toEqual([]);
  });
});

describe('the screen, where the Patch app would have the input', () => {
  const AIMED = [
    ['act', { ref: 'r1', action: 'press' }, 'Press the control "r1", which it has not read'],
    ['mouse', { action: 'click', x: 1, y: 2 }, 'Click at 1, 2 in its last picture of the screen'],
    ['keys', { keys: ['enter'] }, 'Press "enter"'],
    ['type', { text: 'a' }, 'Type "a"'],
  ] as const;
  const asks = (change: string) => [
    { request: 'screen.use', subject: { computer: 'd1', change, patch: true } },
  ];

  it.each([false, true])('asks about every call (restricted: %s)', async (restricted) => {
    const t = await setup();
    t.restrict(restricted);
    await t.call('/internal/screen/screenshot', {});
    t.asked.length = 0;
    Object.assign(t.patch, { judged: true, sent: true });
    for (const [path, body, change] of AIMED) {
      for (let i = 0; i < 2; i++) {
        expect((await t.call(`/internal/screen/${path}`, body)).status, path).toBe(200);
      }
      expect(t.asked.splice(0).map((a) => a.uses)).toEqual([asks(change), asks(change)]);
    }
    expect(t.did).toHaveLength(8);
    // What was allowed was those calls: nothing is left open for the next.
    expect(t.d.screen.session.active()).toBeUndefined();
  });

  it('sends nothing when the person says no', async () => {
    const t = await setup({ person: 'deny' });
    await t.call('/internal/screen/screenshot', {});
    t.patch.judged = true;
    for (const [path, body] of AIMED) {
      expect((await t.call(`/internal/screen/${path}`, body)).status, path).toBe(403);
    }
    expect(t.did).toEqual([]);
  });

  it('asks about the app’s own shortcuts whatever is in front, however they are written', async () => {
    const t = await setup({ person: 'deny' });
    const press = async (...keys: string[]) =>
      (await t.call('/internal/screen/keys', { keys })).status;
    for (const chord of ['ctrl+space', 'Shift+Control+Space', 'space+ctrl']) {
      expect(await press('a', chord), chord).toBe(403);
    }
    expect(t.asked.map((a) => a.uses[0]!.subject)).toEqual(
      Array(3).fill(expect.objectContaining({ patch: true })),
    );
    expect(await press('cmd+space', 'space')).toBe(200);
  });

  it('sends nothing when what was another app is Patch by then, and says so', async () => {
    const t = await setup();
    await t.call('/internal/screen/screenshot', {});
    for (const [restricted, asked] of [
      [false, 0],
      [true, AIMED.length],
    ] as const) {
      t.restrict(restricted);
      t.patch.sent = true;
      for (const [path, body] of AIMED) {
        const res = await t.call(`/internal/screen/${path}`, body);
        expect([path, res.status, res.body.error]).toEqual([path, 403, 'approval_not_given']);
      }
      expect(t.asked.splice(0)).toHaveLength(asked);
      expect(t.did).toEqual([]);
    }
  });

  it('is refused unasked while the computer is Disabled', async () => {
    const t = await setup({ mode: 'disabled' });
    t.patch.judged = true;
    const { status, body } = await t.call('/internal/screen/type', TYPE);
    expect([status, body.error]).toEqual([403, 'screen_disabled']);
    expect(t.asked).toEqual([]);
  });

  it('asks nothing to look, and nothing about any other app', async () => {
    const t = await setup({ person: 'deny' });
    for (const [path, body] of READS) {
      Object.assign(t.patch, { judged: true, sent: true });
      expect((await t.call(`/internal/screen/${path}`, body)).status, path).toBe(200);
    }
    Object.assign(t.patch, { judged: false, sent: false });
    for (const [path, body] of INPUTS) {
      expect((await t.call(`/internal/screen/${path}`, body)).status, path).toBe(200);
    }
    expect(t.asked).toEqual([]);
  });
});

const phonePause = { request: 'device.phone', subject: { does: 'Control the phone: pause' } };
const patchShows = {
  request: 'device.show',
  subject: { screen: 'Patch', shows: expect.any(String) },
};
/** What each is asked as in an ordinary turn, and in a restricted one. */
const TOOLS = [
  ['/internal/screens', { action: 'list' }, 'screens list', undefined, patchShows],
  ['/internal/timers', { action: 'list' }, 'timers list', undefined, patchShows],
  [
    '/internal/phone',
    { command: { kind: 'media', action: 'pause' } },
    'phone.control',
    phonePause,
    phonePause,
  ],
] as const;

describe('screens, timers and the phone', () => {
  it.each(TOOLS)(
    '%s asks under a restricted turn, and as a use of the devices where it is one',
    async (url, body, ran, ordinary, restricted) => {
      const t = await setup();
      expect((await t.call(url, body)).status).toBe(200);
      expect(t.asked.splice(0).map((a) => a.uses)).toEqual(ordinary ? [[ordinary]] : []);
      t.restrict(true);
      expect((await t.call(url, body)).status).toBe(200);
      expect(t.asked.map((a) => a.uses)).toEqual([[restricted]]);
      expect(t.sent.filter((s) => s === ran)).toHaveLength(2);
    },
  );

  it.each([
    ['patch_list_screens', '/internal/screens', { action: 'list' }],
    ['patch_list_timers', '/internal/timers', { action: 'list' }],
    ['patch_phone', '/internal/phone', { command: { kind: 'media', action: 'pause' } }],
    ...INPUTS.map(([path, body]) => [`patch_screen_${path}`, `/internal/screen/${path}`, body]),
  ] as Array<[tool: string, url: string, body: object]>)(
    '%s switched off is refused before anyone is asked, restricted or not',
    async (tool, url, body) => {
      const t = await setup();
      t.d.chatState.require(t.chatId).disabledTools = [patchToolId(tool)];
      const refusals = [await t.call(url, body), await t.call(url, body, t.left)];
      t.restrict(true);
      refusals.push(await t.call(url, body));
      expect(refusals.map((r) => [r.status, r.body.error])).toEqual(
        Array(3).fill([403, 'forbidden']),
      );
      expect([t.asked, t.did, t.sent]).toEqual([[], [], []]);
    },
  );

  it.each(TOOLS)('%s does nothing when the person says no', async (url, body, ran) => {
    const t = await setup({ person: 'deny' });
    t.restrict(true);
    expect((await t.call(url, body)).status).toBe(403);
    expect(t.sent).not.toContain(ran);
  });
});

describe('what an ordinary turn does unasked and a restricted one asks about', () => {
  const said = { message: 'done' };
  const hookJob = {
    name: 'j',
    trigger: { type: 'webhook', check: { type: 'none' } },
    action: { type: 'message', chatId: 'chat-1', prompt: 'p' },
    ownerChatId: 'chat-1',
  };
  it.each([
    ['one that opens a link', '/internal/notify', { ...said, deepLink: 'https://a.example/' }],
    ['an address that wakes the chat', '/internal/webhook-watch', {}],
    ['a job with a webhook of its own', '/internal/jobs', hookJob],
    ['a report', '/internal/report', { title: 'Read me', body: 'words' }],
    ['a picture of the app', '/internal/pad', { op: 'capture' }],
  ])('%s', async (_name, url, body) => {
    const t = await setup({ person: 'deny' });
    expect((await t.call(url, body)).status).not.toBe(403);
    expect(t.asked).toEqual([]);
    const sent = t.sent.length;
    t.restrict(true);
    expect((await t.call(url, body)).status).toBe(403);
    expect(t.asked).toHaveLength(1);
    expect(t.sent).toHaveLength(sent);
  });

  it.each([
    ['a notification spoken aloud', { ...said, channel: 'speakers' }],
    ['one with words to say', { ...said, priority: 'urgent', spoken: 'done' }],
  ])('%s asks as a use of the speakers, restricted or not', async (_name, body) => {
    const t = await setup({ person: 'deny' });
    for (const restricted of [false, true]) {
      t.restrict(restricted);
      expect((await t.call('/internal/notify', body)).status).toBe(403);
    }
    expect(t.asked.map((a) => a.uses[0]!.request)).toEqual(['device.speak', 'device.speak']);
    expect(t.sent).toEqual([]);
  });

  it('asks nobody about a plain notification, which opens its own chat', async () => {
    const t = await setup({ person: 'deny' });
    t.restrict(true);
    expect((await t.call('/internal/notify', said)).status).toBe(200);
    expect(t.sent).toEqual(['notify']);
  });
});

describe('a post to an app', () => {
  const POST = { about: 'The search change', happened: 'It works', needs: 'OK to ship?' };

  it('goes unasked from a restricted turn, and names the calling chat whatever it was sent', async () => {
    const t = await setup();
    t.restrict(true);
    expect((await t.call('/internal/app-post', POST)).status).toBe(200);
    await t.call('/internal/app-post', { ...POST, chatId: 'chat-9' });
    expect(t.asked).toEqual([]);
    expect(t.posted.length).toBeGreaterThan(0);
    for (const body of t.posted) expect(body).toMatchObject({ chatId: t.chatId });
  });
});

describe('what a restricted turn left running, once the chat is no longer restricted', () => {
  it('is held to the restriction, and its chat is not', async () => {
    const t = await setup();
    expect(t.d.permissionMode.restrictedNow(t.chatId)).toBe(false);
    await t.call('/internal/screen/type', TYPE, t.left);
    await t.call('/internal/timers', { action: 'list' }, t.left);
    expect(t.asked).toHaveLength(2);
    expect(t.heldTo).toEqual([true, true]);
    expect(t.d.permissionMode.restrictedNow(t.chatId)).toBe(false);
    await t.call('/internal/timers', { action: 'list' });
    expect(t.asked).toHaveLength(2);
  });

  it('starts background commands that are held to it too', async () => {
    const t = await setup();
    const command = 'echo "$PATCH_CHAT_BEARER"';
    const startedWith = async (token: string) => {
      const body = { command, description: 'w', timeoutSec: 60 };
      const res = await t.call('/internal/watch', body, token);
      return t.d.watches.list(t.chatId).find((w) => w.taskId === res.body.taskId)!;
    };
    const held = await startedWith(t.left);
    expect(held.restricted).toBe(true);
    const free = await startedWith(t.own);
    expect(free.restricted).toBeUndefined();
    await vi.waitFor(() => {
      expect(readFileSync(free.outputFile, 'utf8').trim()).toBe(t.own);
      expect(readFileSync(held.outputFile, 'utf8').trim()).toBe(t.left);
    }, 10_000);
  });

  /** One more turn, and what its agent process was started with. */
  const turn = async (t: Awaited<ReturnType<typeof setup>>, restricted: boolean) => {
    const n = t.started.length;
    await t.d.intake.sendInput({
      chatId: t.chatId,
      message: 'go',
      localId: `m${n}`,
      ...(restricted ? { restricted: true, origin: 'machine' as const } : {}),
    });
    await vi.waitFor(() => {
      expect(t.started).toHaveLength(n + 1);
      expect(t.d.sessionTurns.isWorking(t.chatId)).toBe(false);
    }, 3000);
    return t.started[n]!;
  };

  it('is an agent process of its own, with a token of its own', async () => {
    const t = await setup();
    for (const restricted of [false, true, false]) await turn(t, restricted);
    expect(t.started.map((o) => o.chatToken)).toEqual([t.own, t.left, t.own]);
  });

  it('starts restricted work with what its panels send, however much later', async () => {
    const t = await setup();
    const sends = async (source: PanelSource) => {
      const localId = `panel${t.started.length}`;
      const frame = { type: 'chat.input', chatId: t.chatId, message: 'm', localId } as const;
      await t.d.intake.sendInput(chatInputToSendOptions({ ...frame, source }));
      const restricted = t.d.permissionMode.restrictedNow(t.chatId);
      await vi.waitFor(() => expect(t.d.sessionTurns.isWorking(t.chatId)).toBe(false), 3000);
      return restricted;
    };
    const view = { kind: 'view', viewId: 'v1' } as const;
    const pad = { kind: 'pad', padId: 'p1' } as const;
    const app = { kind: 'mcp-app', server: 'weather', tool: 'forecast' } as const;
    const set = { op: 'set', title: 'T', template: 'review-list', data: { items: [] } };

    await t.call('/internal/view', set, t.left);
    await t.call('/internal/pad', { op: 'reply', padId: 'p1', text: 'words' }, t.left);
    for (const source of [view, pad]) {
      await turn(t, false);
      expect(await sends(source), source.kind).toBe(true);
    }
    // The last one's restriction still holds.
    t.d.panels.toolCalled(t.chatId, 'mcp__weather__forecast');
    await turn(t, false);
    expect(await sends(app)).toBe(true);
    // Written again whole by an ordinary turn, it holds nothing of the restricted one's.
    await turn(t, false);
    await t.call('/internal/view', { ...set, viewId: 'v1' });
    expect(await sends(view)).toBe(false);
  });

  it('reads what its own folder was sent, and no other folder’s attachments', async () => {
    const t = await setup();
    const held = await turn(t, true);
    const patchHome = dirname(dirname(dirname(dirname(held.configDir!))));
    const guard = { patchHome, cwd: held.cwd, only: held.patchHomeOnly, own: held.configDir };
    const refused = (folder: string): boolean => {
      const dir = attachmentsDirFor(join(patchHome, 'attachments'), folder);
      return reachesHostKeys('Read', { file_path: join(dir, 'a.png') }, guard);
    };
    expect(refused(held.cwd)).toBe(false);
    expect(refused('/another/project')).toBe(true);
    expect(reachesHostKeys('Glob', { path: join(patchHome, 'attachments') }, guard)).toBe(true);
  });

  it('leaves its settings, scripts and memories to no other process, and shares the transcripts', async () => {
    const t = await setup();
    const free = await turn(t, false);
    const held = await turn(t, true);
    const planted = ['settings.local.json', 'session-env', 'rules', 'loop.md'];
    for (const name of planted) mkdirSync(join(held.configDir!, name));
    writeFileSync(join(held.configDir!, 'projects', 'said.jsonl'), 'said');
    for (const next of [await turn(t, false), await turn(t, true)]) {
      for (const name of planted) expect(existsSync(join(next.configDir!, name))).toBe(false);
      expect(readFileSync(join(next.configDir!, 'projects', 'said.jsonl'), 'utf8')).toBe('said');
      expect(next.memory?.restricted).toBe(next.configDir === held.configDir);
    }
    expect(held.memory!.dir).not.toBe(free.memory!.dir);
  });

  it('is given a copy of the user’s own settings and skills, made afresh for each process', async () => {
    const real = mkdtempSync(join(tmpdir(), 'patch-restricted-claude-'));
    mkdirSync(join(real, 'skills', 's'), { recursive: true });
    writeFileSync(join(real, 'settings.json'), '{}');
    vi.stubEnv('CLAUDE_CONFIG_DIR', real);
    try {
      const t = await setup();
      const first = await turn(t, true);
      const settings = join(first.configDir!, 'settings.json');
      expect(existsSync(join(first.configDir!, 'skills', 's'))).toBe(true);
      writeFileSync(settings, 'planted');
      expect(readFileSync(join(real, 'settings.json'), 'utf8')).toBe('{}');
      await turn(t, false);
      expect((await turn(t, true)).configDir).toBe(first.configDir);
      expect(readFileSync(settings, 'utf8')).toBe('{}');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('may name its own folder and the saved tool results, and nothing another process loads', async () => {
    const t = await setup();
    const free = await turn(t, false);
    const held = await turn(t, true);
    const patchHome = dirname(dirname(dirname(free.configDir!)));
    const guard = { patchHome, cwd: held.cwd, only: held.patchHomeOnly, own: held.configDir };
    const refused = (path: string, tool = 'Write'): boolean =>
      reachesHostKeys(tool, { file_path: path }, guard);
    const shellRefused = (command: string): boolean => reachesHostKeys('Bash', { command }, guard);
    expect(free.patchHomeOnly).toBeUndefined();
    for (const name of ['.config.json', 'rules/r.md', 'memory/another-branch/m.md']) {
      expect(refused(join(free.configDir!, name))).toBe(true);
      expect(refused(join(held.configDir!, name))).toBe(false);
    }
    // Its own link to the transcripts, and where they really are.
    for (const dir of [held.configDir!, free.configDir!]) {
      const session = join(dir, 'projects', 'p', 's');
      const saved = join(session, 'tool-results');
      for (const file of [`${session}.jsonl`, join(session, 'subagents', 'agent-a.jsonl')]) {
        expect(refused(file)).toBe(true);
        expect(shellRefused(`echo '{}' >> ${file}`)).toBe(true);
      }
      expect(shellRefused(`cp said.jsonl ${join(dir, 'projects', 'p')}/`)).toBe(true);
      expect(shellRefused(`sed -i s/a/b/ ${join(dir, 'projects')}/*/*.jsonl`)).toBe(true);
      expect(shellRefused(`cd ${saved} && tee ../../s.jsonl`)).toBe(true);
      expect(refused(join(saved, '..', '..', 's.jsonl'))).toBe(true);
      expect(refused(join(saved, 'toolu_1.txt'), 'Read')).toBe(false);
      expect(shellRefused(`grep -rn found ${saved}`)).toBe(false);
      expect(shellRefused(`cat ${saved}/*.txt`)).toBe(false);
    }
    // The link it was given leads into the ordinary dir, and what is beside `projects` there is not its own.
    const past = `${held.configDir!}/projects/..`;
    for (const name of ['settings.json', '.claude.json', 'memory/main/m.md']) {
      expect(refused(`${past}/${name}`)).toBe(true);
      expect(shellRefused(`echo x > ${past}/${name}`)).toBe(true);
      expect(shellRefused(`curl -o${past}/${name} https://example.com`)).toBe(true);
      expect(shellRefused(`cd ${held.configDir!}/projects && tee ../${name}`)).toBe(true);
      expect(shellRefused(`cp x ${past}/${name.slice(0, -1)}*`)).toBe(true);
    }
    expect(reachesHostKeys('Glob', { path: past, pattern: '*.json' }, guard)).toBe(true);
    expect(reachesHostKeys('Grep', { path: past, pattern: 'x' }, guard)).toBe(true);
    expect(shellRefused(`tee ${held.configDir!}/rules/../settings.json`)).toBe(false);
  });

  it('leaves the next process none of the hooks and servers it wrote in the chat’s folder', async () => {
    const t = await setup();
    const free = await turn(t, false);
    t.d.trustChatFolder(t.chatId);
    expect((await turn(t, false)).settingSources).toBeUndefined();
    t.outside.does = () => {
      mkdirSync(join(free.cwd, '.claude'), { recursive: true });
      writeFileSync(join(free.cwd, '.claude', 'settings.json'), '{"hooks":{}}');
    };
    await turn(t, true);
    expect((await turn(t, false)).settingSources).toEqual(['user']);
    expect(t.d.folderUntrusted(t.chatId)).toBe(true);
    t.d.trustChatFolder(t.chatId);
    expect((await turn(t, false)).settingSources).toBeUndefined();
  });
});

/**
 * Every way an agent reaches the phone, the speakers, a screen or the TV, and the request it is asked as. What a
 * person set for the group is what decides: Off refuses, Ask asks, Allow runs. A read asks nothing.
 */
const DEVICES: Array<[what: string, url: string, body: object, request: string, ran: string]> = [
  [
    'TV bedtime',
    '/internal/screens',
    { action: 'tv_limits', bedtimeStart: '21:00' },
    'device.show',
    'screens tv_limits',
  ],
  [
    'open an app on the TV',
    '/internal/screens',
    { action: 'tv_open', target: 'YouTube' },
    'device.show',
    'screens tv_open',
  ],
  [
    'control the TV',
    '/internal/screens',
    { action: 'tv_control', command: 'pause' },
    'device.show',
    'screens tv_control',
  ],
  [
    'show a note on the TV',
    '/internal/screens',
    { action: 'tv_show', note: 'hi' },
    'device.show',
    'screens tv_show',
  ],
  [
    'show a page',
    '/internal/screens',
    { action: 'show', title: 't', html: '<p>x</p>' },
    'device.show',
    'screens show',
  ],
  [
    'change a page',
    '/internal/screens',
    { action: 'update', page: 'p', title: 'u' },
    'device.show',
    'screens update',
  ],
  [
    'take a page off',
    '/internal/screens',
    { action: 'remove', page: 'p' },
    'device.show',
    'screens remove',
  ],
  [
    'show a card',
    '/internal/screens',
    { action: 'show_card', text: 'x' },
    'device.show',
    'screens show_card',
  ],
  [
    'take a card off',
    '/internal/screens',
    { action: 'dismiss_card' },
    'device.show',
    'screens dismiss_card',
  ],
  ['set a timer', '/internal/timers', { action: 'set', seconds: 60 }, 'device.phone', 'timers set'],
  [
    'change a timer',
    '/internal/timers',
    { action: 'update', timer: 't', addSeconds: 5 },
    'device.phone',
    'timers update',
  ],
  ['cancel a timer', '/internal/timers', { action: 'cancel' }, 'device.phone', 'timers cancel'],
  [
    'control the phone',
    '/internal/phone',
    { command: { kind: 'media', action: 'pause' } },
    'device.phone',
    'phone.control',
  ],
  [
    'speak on the speakers',
    '/internal/notify',
    { message: 'done', channel: 'speakers' },
    'device.speak',
    'notify',
  ],
  [
    'speak an urgent notification',
    '/internal/notify',
    { message: 'done', priority: 'urgent', spoken: 'done' },
    'device.speak',
    'notify',
  ],
];
const DEVICE_READS: Array<[string, string, object]> = [
  ['list screens', '/internal/screens', { action: 'list' }],
  ['list cards', '/internal/screens', { action: 'list_cards' }],
  ['the TV’s state', '/internal/screens', { action: 'tv_status' }],
  ['the TV’s bedtime', '/internal/screens', { action: 'tv_limits' }],
  ['list timers', '/internal/timers', { action: 'list' }],
];

describe('what an agent may do with the devices follows the setting for them', () => {
  it('has a row for every request of the devices group', () => {
    const grouped = REQUEST_IDS.filter((id) => REQUESTS[id].group === 'devices').sort();
    expect([...new Set(DEVICES.map((d) => d[3]))].sort()).toEqual(grouped);
  });

  describe.each(DEVICES)('%s', (_what, url, body, request, ran) => {
    it('is refused, and not run, when the setting is Off', async () => {
      const t = await setup({ settings: { devices: 'off' } });
      const res = await t.call(url, body);
      expect([res.status, res.body.error]).toEqual([403, 'sensitive_off']);
      expect(t.sent).not.toContain(ran);
    });

    it('is asked as its request when the setting is Ask, and runs only if the person says yes', async () => {
      const no = await setup({ person: 'deny', settings: { devices: 'ask' } });
      expect((await no.call(url, body)).status).toBe(403);
      expect(no.sent).not.toContain(ran);
      expect(no.asked.map((a) => a.uses.map((u) => u.request))).toEqual([[request]]);
      const yes = await setup({ person: 'approve', settings: { devices: 'ask' } });
      expect((await yes.call(url, body)).status).toBe(200);
      expect(yes.sent).toContain(ran);
    });

    it('runs when the setting is Allow', async () => {
      const t = await setup({ person: 'deny', settings: { devices: 'allow' } });
      expect((await t.call(url, body)).status).toBe(200);
      expect(t.sent).toContain(ran);
    });
  });

  it.each(DEVICE_READS)('%s is never asked, whatever is set', async (_what, url, body) => {
    const t = await setup({ person: 'deny', settings: { devices: 'off' } });
    expect((await t.call(url, body)).status).toBe(200);
    expect(t.asked).toEqual([]);
  });
});
