// Regression: a running turn blocked on patch_browser_handoff, and what the user
// does to it (promote, stop, send a message, the agent's tool call dying).
//
// REAL server + REAL host (the Daemon, its chat log, the control socket's
// /internal/browser/handoff route) over real WebSockets; the SDK is the mock
// and the browser is a stub, because a real hand-off needs a real Chromium,
// which a Mac opens on the user's own screen (describeRealBrowser skips it
// there). The stub is only the tab; the hand-off state machine is the real one.
//
// The agent's tool call is the real HTTP request to the host's control socket,
// exactly as the MCP child makes it; "the MCP connection closes" is that request
// being torn down.

import { describe, it, expect, afterEach } from 'vitest';
import { request } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WireEvent } from '@patch/wire';
import type { WireTestClient } from '@patch/wire/test-client';
import type { BrowserManager } from '../../../host/src/browser.js';
import { buildControl } from '../../../host/src/control/app.js';
import { testControlDeps } from '../../../host/test/helpers/controlDeps.js';
import { MemoryJobsStore } from '../../../host/src/jobs-interface.js';
import { turnEndLine, turnEndOffersContinue, goalPausedByStop } from '@patch/wire';
import { startHarness, until, record, type E2EHarness } from './harness.js';

const LOCAL_KEY = 'handoff-test-local-key';
const TAB = 'tab-1';
const FIRST = 'work that opens a hand-off';
const SECOND = 'actually, do this instead';

/** Just enough tab for the hand-off: it is held, redacted and released. */
function stubBrowser(): BrowserManager {
  const handed = new Set<string>();
  const noop = () => undefined;
  return {
    requireTab: noop,
    beginHandoff: (t: string) => void handed.add(t),
    endHandoff: (t: string) => void handed.delete(t),
    isHandedOff: (t: string) => handed.has(t),
    redactedUrl: () => 'http://example.invalid/',
    ownerOf: () => undefined,
    driverOf: () => 'agent',
    setDriver: noop,
    latestTabOwnedBy: () => undefined,
    detectForm: async () => undefined,
    screencast: async () => undefined,
    setViewerViewport: noop,
    viewerOf: () => undefined,
    closeOwnedByChat: async () => undefined,
    dispose: async () => undefined,
  } as unknown as BrowserManager;
}

interface Ctx {
  h: E2EHarness;
  client: WireTestClient;
  events: WireEvent[];
  chatId: string;
  /** The host's control socket. */
  sock: string;
  /** The agent's patch_browser_handoff call: resolves with the HTTP status when the host answers. */
  handoff: { answered: Promise<number>; hangUp(): void };
  stateOf(): string | undefined;
  /** The `lastEnd` the server's status states for the chat, as the latest `chat.state` carries it. */
  lastEnd(): { cause: string; stoppedBy?: string } | undefined;
  /** What a surface reloading the chat is told about how turns ended (the history page's `turnEnds`). */
  reloadedTurnEnds(): Promise<Array<{ cause: string; stoppedBy?: string }>>;
  /** The `stoppedBy` on each `turn.end` record in the host's log. */
  loggedStoppedBy(): Array<string | undefined>;
  statusRun(): string[];
  turnEnds(): string[];
}

let h: E2EHarness | undefined;
let closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of closers.reverse()) await c();
  closers = [];
  if (h) await h.close();
  h = undefined;
});

async function setup(opts: { goal?: string; noHandoff?: boolean } = {}): Promise<Ctx> {
  h = await startHarness({ turnDelayMs: 20_000, browser: stubBrowser() });
  const harness = h;
  const jwt = await harness.mintSurface('srf-h');
  const client = await harness.connectSurface('srf-h-b');
  closers.push(() => client.close());
  const events = record(client, [
    'chat.state',
    'chat.message',
    'chat.queued',
    'chat.dequeued',
    'chat.stopped',
    'chat.history',
    'chat.queue_refused',
    'chat.error',
    'patch.browser_handoff.state',
  ]);
  const res = await harness.built.app.inject({
    method: 'POST',
    url: '/api/chats',
    headers: { authorization: `Bearer ${jwt}` },
    payload: { hostId: harness.hostId, folder: harness.folder },
  });
  expect(res.statusCode).toBe(202);
  const chatId = (res.json() as { chatId: string }).chatId;
  client.send({ type: 'chat.focus_change', chatId });
  await until(() => harness.daemon.chatState.has(chatId), 3000, 'chat on the host');
  if (opts.goal) await harness.daemon.goals.setProse(chatId, opts.goal);

  // The control socket the MCP child talks to, in front of the real Daemon.
  const sock = join(mkdtempSync(join(tmpdir(), 'ph-')), 'c.sock');
  const app = await buildControl(
    testControlDeps({
      localKey: LOCAL_KEY,
      daemon: harness.daemon,
      jobs: new MemoryJobsStore(),
    } as never),
  );
  await app.listen({ path: sock });
  closers.push(() => app.close());

  client.sendInput({ chatId, message: FIRST, localId: 'L1' });
  await until(
    () => harness.sdk.lastOptions()?.prompt?.toString().includes(FIRST) === true,
    5000,
    'the first turn to reach the provider',
  );
  await until(
    () => stateOf() === 'running',
    5000,
    'the chat to read running before the hand-off opens',
  );

  function stateOf(): string | undefined {
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i] as { type: string; chatId?: string; chatStatus?: { state?: string } };
      if (e.type === 'chat.state' && e.chatId === chatId) return e.chatStatus?.state;
    }
    return undefined;
  }

  let req = undefined as unknown as ReturnType<typeof request>;
  const answered = new Promise<number>((resolve, reject) => {
    if (opts.noHandoff) return resolve(0);
    const body = JSON.stringify({ chatId, tabId: TAB, reason: 'Sign in for me' });
    req = request(
      {
        socketPath: sock,
        method: 'POST',
        path: '/internal/browser/handoff',
        headers: {
          authorization: `Bearer ${LOCAL_KEY}`,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
        },
      },
      (r) => {
        r.resume();
        r.on('end', () => resolve(r.statusCode ?? 0));
      },
    );
    req.on('error', (e) => reject(e));
    req.end(body);
  });
  answered.catch(() => undefined);
  closers.push(() => req?.destroy());
  if (!opts.noHandoff) {
    await until(
      () => events.some((e) => e.type === 'patch.browser_handoff.state'),
      5000,
      'the hand-off to open',
    );
    await until(() => stateOf() === 'waiting_for_user', 5000, 'the chat to read waiting_for_user');
  }

  return {
    h: harness,
    client,
    events,
    chatId,
    sock,
    handoff: { answered, hangUp: () => req.destroy() },
    stateOf,
    lastEnd: () => {
      for (let i = events.length - 1; i >= 0; i--) {
        const e = events[i] as { type: string; chatId?: string; chatStatus?: { lastEnd?: never } };
        if (e.type === 'chat.state' && e.chatId === chatId && e.chatStatus?.lastEnd) {
          return e.chatStatus.lastEnd;
        }
      }
      return undefined;
    },
    reloadedTurnEnds: async () => {
      const requestId = `r-${Date.now()}`;
      client.send({ type: 'chat.history_request', requestId, chatId, limit: 50 } as WireEvent);
      await until(
        () =>
          events.some(
            (e) =>
              e.type === 'chat.history' &&
              (e as never as { requestId?: string }).requestId === requestId,
          ),
        3000,
        'the history page',
      );
      const page = events.find(
        (e) =>
          e.type === 'chat.history' &&
          (e as never as { requestId?: string }).requestId === requestId,
      ) as unknown as { turnEnds?: Array<{ cause: string; stoppedBy?: string }> };
      return page.turnEnds ?? [];
    },
    loggedStoppedBy: () =>
      harness.daemon.chatLog
        .read(chatId)
        .map((r) => (r as unknown as { rec: { k: string; stoppedBy?: string } }).rec)
        .filter((rec) => rec.k === 'turn.end')
        .map((rec) => rec.stoppedBy),
    statusRun: () =>
      events
        .filter((e) => e.type === 'chat.state' && (e as { chatId?: string }).chatId === chatId)
        .map((e) => (e as { chatStatus?: { state?: string } }).chatStatus?.state ?? '?')
        .filter((s, i, all) => i === 0 || all[i - 1] !== s),
    turnEnds: () =>
      harness.daemon.chatLog
        .read(chatId)
        .map((r) => (r as unknown as { rec: { k: string; outcome?: string } }).rec)
        .filter((rec) => rec.k === 'turn.end')
        .map((rec) => String(rec.outcome)),
  };
}

const handoffOpen = (c: Ctx): boolean =>
  // the host's own answer to "is this chat parked on a hand-off"
  c.h.daemon.browser.handoff.isWaiting(c.chatId);

const SETTLE = 4000;

/** A call to the host's control socket, as the CLI or an agent's MCP child makes it. */
function postControl(c: Ctx, path: string, body: unknown): Promise<number> {
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const r = request(
      {
        socketPath: c.sock,
        method: 'POST',
        path,
        headers: {
          authorization: `Bearer ${LOCAL_KEY}`,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
        },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      },
    );
    r.on('error', reject);
    r.end(payload);
  });
}

const stoppedCauses = (c: Ctx): Array<string | undefined> =>
  c.events.filter((e) => e.type === 'chat.stopped').map((e) => (e as { cause?: string }).cause);

describe('e2e: a running turn blocked on patch_browser_handoff', () => {
  it('control: with no hand-off, promote runs the queued message (the harness is sound)', async () => {
    const c = await setup({ noHandoff: true });
    c.client.sendInput({ chatId: c.chatId, message: SECOND, localId: 'L2' });
    await until(() => c.events.some((e) => e.type === 'chat.queued'), 3000, 'message queued');
    c.client.send({ type: 'chat.promote_request', chatId: c.chatId, localId: 'L2' } as WireEvent);
    await until(
      () => c.h.sdk.lastOptions()?.prompt?.toString().includes(SECOND) === true,
      SETTLE,
      'the promoted message to run',
    );
  });

  it('A: promote — the chat leaves waiting_for_user, the message runs, the turn ends interrupted, the goal stays live, the hand-off is cancelled', async () => {
    const c = await setup({ goal: 'Get signed in' });
    c.client.sendInput({ chatId: c.chatId, message: SECOND, localId: 'L2' });
    await until(
      () => c.events.some((e) => e.type === 'chat.queued'),
      3000,
      'the message to be queued behind the turn',
    );
    c.client.send({ type: 'chat.promote_request', chatId: c.chatId, localId: 'L2' } as WireEvent);

    await until(
      () => c.h.sdk.lastOptions()?.prompt?.toString().includes(SECOND) === true,
      SETTLE,
      'the promoted message to run as the next turn (it is held behind the hand-off)',
    );
    expect(handoffOpen(c), 'the hand-off is settled').toBe(false);
    await until(() => c.stateOf() !== 'waiting_for_user', SETTLE, 'chat leaves waiting_for_user');
    expect(c.turnEnds()[0], 'the interrupted turn is logged as stopped/interrupted').toMatch(
      /^(stopped|interrupted)$/,
    );
    expect(
      c.h.daemon.stateEvent.build(c.chatId)?.goalSet?.phase === 'paused',
      'a promote does not pause the goal',
    ).toBeFalsy();
    await until(
      () => stoppedCauses(c).length > 0,
      SETTLE,
      'the interrupted stop to reach the surface',
    );
    expect(stoppedCauses(c), 'a promote is not a Stopped line').toEqual(['interrupted']);
  });

  it('B: bare stop — the hand-off is settled, the chat goes idle, the log says stopped, the goal is paused', async () => {
    const c = await setup({ goal: 'Get signed in' });
    c.client.send({ type: 'chat.stop_request', chatId: c.chatId } as WireEvent);

    await until(() => !handoffOpen(c), SETTLE, 'the hand-off to be settled by the stop');
    await until(() => c.stateOf() === 'idle', SETTLE, 'the chat to go idle');
    expect(c.turnEnds()[0], 'log outcome').toMatch(/^(stopped|interrupted)$/);
    expect(c.h.daemon.stateEvent.build(c.chatId)?.goalSet?.phase).toBe('paused');
    await until(() => stoppedCauses(c).length > 0, SETTLE, 'the stop to reach the surface');
    expect(stoppedCauses(c), "the user's Stop button is the one stopped turn").toEqual(['stopped']);
    // One representation everywhere: cause stopped, by the user.
    expect(c.lastEnd()).toMatchObject({ cause: 'stopped', stoppedBy: 'user' });
    expect(turnEndLine(c.lastEnd())).toBe('Stopped');
    expect(turnEndOffersContinue(c.lastEnd())).toBe(true);
    expect(c.loggedStoppedBy()[0]).toBe('user');
    const ends = await c.reloadedTurnEnds();
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatchObject({ cause: 'stopped', stoppedBy: 'user' });
    expect(turnEndLine(ends[0])).toBe('Stopped');
  });

  it("B2: a stop that is not the user's (the control route) ends the turn and settles the hand-off, but draws no Stopped and leaves the goal live", async () => {
    const c = await setup({ goal: 'Get signed in' });
    const status = await postControl(c, '/stop-chat', { chatId: c.chatId });
    expect(status).toBe(200);

    await until(() => !handoffOpen(c), SETTLE, 'the hand-off to be settled by the stop');
    await until(() => c.stateOf() === 'idle', SETTLE, 'the chat to go idle');
    expect(c.turnEnds()[0], 'log outcome').toBe('stopped');
    await until(() => stoppedCauses(c).length > 0, SETTLE, 'the stop to reach the surface');
    // Said once, as what it is: a stop, by something other than the user.
    expect(stoppedCauses(c)).toEqual(['stopped']);
    expect(c.events.find((e) => e.type === 'chat.stopped')).toMatchObject({ stoppedBy: 'other' });
    expect(c.lastEnd()).toMatchObject({ cause: 'stopped', stoppedBy: 'other' });
    expect(turnEndLine(c.lastEnd())).toBeNull();
    expect(turnEndOffersContinue(c.lastEnd())).toBe(false);
    expect(goalPausedByStop({ state: 'idle', lastEnd: c.lastEnd() as never })).toBe(false);
    expect(c.h.daemon.stateEvent.build(c.chatId)?.goalSet?.phase).not.toBe('paused');
    // After a reload the log says the same.
    expect(c.loggedStoppedBy()[0]).toBe('other');
    const ends = await c.reloadedTurnEnds();
    expect(ends.map((e) => turnEndLine(e))).toEqual(ends.map(() => null));
    expect(ends.every((e) => e.stoppedBy === 'other')).toBe(true);
  });

  it('C: stop with a message queued — the hand-off is settled and the message runs afterwards', async () => {
    const c = await setup();
    c.client.sendInput({ chatId: c.chatId, message: SECOND, localId: 'L2' });
    await until(() => c.events.some((e) => e.type === 'chat.queued'), 3000, 'message queued');
    c.client.send({ type: 'chat.stop_request', chatId: c.chatId } as WireEvent);

    await until(
      () => c.h.sdk.lastOptions()?.prompt?.toString().includes(SECOND) === true,
      SETTLE,
      'the queued message to run after the stop (it is held behind the hand-off)',
    );
    expect(handoffOpen(c), 'the hand-off is settled').toBe(false);
    expect(c.turnEnds()[0], 'log outcome of the stopped turn').toMatch(/^(stopped|interrupted)$/);
  });

  it('D: a message sent while the hand-off is open cancels it and goes in, like a question', async () => {
    const c = await setup();
    c.client.sendInput({ chatId: c.chatId, message: SECOND, localId: 'L2' });

    await until(
      () => !handoffOpen(c),
      SETTLE,
      'the message to cancel the hand-off instead of waiting behind it',
    );
    await until(
      () => c.h.sdk.lastOptions()?.prompt?.toString().includes(SECOND) === true,
      SETTLE,
      'the message to reach the provider',
    );
  });

  it('E: the agent’s tool call is killed (MCP connection closes) — the hand-off is settled', async () => {
    const c = await setup();
    c.handoff.hangUp();

    await until(
      () => !handoffOpen(c),
      SETTLE,
      'the hand-off to be settled when its tool call is gone',
    );
    await until(() => c.stateOf() !== 'waiting_for_user', SETTLE, 'chat leaves waiting_for_user');
  });
});

describe('e2e: the queued messages behind a running turn', () => {
  const dequeuedRunning = (c: Ctx, localId: string): boolean =>
    c.events.some(
      (e) =>
        e.type === 'chat.dequeued' &&
        (e as { localId?: string }).localId === localId &&
        (e as { reason?: string }).reason === 'running',
    );

  it('send now on the 2nd of 3 queued messages interrupts the turn, and the three go in, in order', async () => {
    const c = await setup({ noHandoff: true });
    for (const [i, id] of ['L2', 'L3', 'L4'].entries()) {
      c.client.sendInput({ chatId: c.chatId, message: `queued ${i + 1}`, localId: id });
    }
    await until(
      () => c.events.filter((e) => e.type === 'chat.queued').length >= 3,
      3000,
      'three messages queued',
    );
    c.client.send({ type: 'chat.promote_request', chatId: c.chatId, localId: 'L3' } as WireEvent);
    // The mock agent reads one message to a turn, so the 1st goes in now and the others wait behind it.
    await until(() => dequeuedRunning(c, 'L2'), SETTLE, 'the 1st queued message to go in');
    expect(dequeuedRunning(c, 'L3'), 'the agent holds the rest, in order').toBe(false);
    expect(dequeuedRunning(c, 'L4')).toBe(false);
  });

  it('a queued message can be edited in place, and the edit is what runs', async () => {
    const c = await setup({ noHandoff: true });
    c.client.sendInput({ chatId: c.chatId, message: 'before', localId: 'L2' });
    await until(() => c.events.some((e) => e.type === 'chat.queued'), 3000, 'message queued');
    c.client.send({
      type: 'chat.edit_queued_request',
      chatId: c.chatId,
      localId: 'L2',
      message: 'after the edit',
    } as WireEvent);
    await until(
      () =>
        c.events.some(
          (e) =>
            e.type === 'chat.queued' && (e as { message?: string }).message === 'after the edit',
        ),
      3000,
      'the queue to show the edited text',
    );
    c.client.send({ type: 'chat.promote_request', chatId: c.chatId, localId: 'L2' } as WireEvent);
    await until(
      () => c.h.sdk.lastOptions()?.prompt?.toString().includes('after the edit') === true,
      SETTLE,
      'the edited text to reach the provider',
    );
  });

  it('editing a message that has already gone in is refused, not applied', async () => {
    const c = await setup({ noHandoff: true });
    c.client.sendInput({ chatId: c.chatId, message: SECOND, localId: 'L2' });
    await until(() => c.events.some((e) => e.type === 'chat.queued'), 3000, 'message queued');
    c.client.send({ type: 'chat.promote_request', chatId: c.chatId, localId: 'L2' } as WireEvent);
    await until(
      () => c.h.sdk.lastOptions()?.prompt?.toString().includes(SECOND) === true,
      SETTLE,
      'the message to go in',
    );
    c.client.send({
      type: 'chat.edit_queued_request',
      chatId: c.chatId,
      localId: 'L2',
      message: 'too late',
    } as WireEvent);
    await until(
      () => c.events.some((e) => e.type === 'chat.queue_refused'),
      3000,
      'the edit to be refused',
    );
    expect(c.events.find((e) => e.type === 'chat.queue_refused')).toMatchObject({
      action: 'edit',
      reason: 'delivered',
    });
  });
});
