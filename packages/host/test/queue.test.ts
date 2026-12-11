// spec/04 ## Message queueing. The queue itself lives on the server; a host that
// is busy hands the message back (`host.queue_input`) and runs what the server
// sends when its facts say it is free. These tests run the host against a small
// stand-in for that queue (test-setup/serverQueue.ts) and check what a stop and
// a promote do to the turns behind the one that is running.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { type HostOptions } from '../src/hostOptions.js';
import { PERMISSION_STOPPED_MESSAGE } from '../src/chat/permissionPolicy.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { type SdkBackend } from '../src/sdkBackend.js';
import { asServerSees } from './serverView.js';
import { fakeAccountService } from '../src/testingAccountService.js';

const silent = pino({ level: 'silent' });

/**
 * A backend whose every turn BLOCKS until the test releases it — lets us hold a
 * turn in `running` while we queue more input, then drain deterministically.
 * Records prompt arrival order so we can assert FIFO execution.
 */
function gatedBackend() {
  const gates: Array<() => void> = [];
  const prompts: string[] = [];
  const backend: SdkBackend = {
    async *run(opts): AsyncIterable<{ type: string; [k: string]: unknown }> {
      prompts.push(opts.prompt);
      await new Promise<void>((resolve) => gates.push(resolve));
      yield { type: 'result', sessionId: 'sess' };
      yield { type: 'assistant', content: `reply:${opts.prompt}`, sessionId: 'sess' };
    },
  };
  // Release the OLDEST still-blocked turn.
  const releaseNext = (): void => {
    const g = gates.shift();
    if (g) g();
  };
  return { backend, prompts, releaseNext, gateCount: () => gates.length };
}

/**
 * Like `gatedBackend`, but the blocked turn HONOURS its abortController the way
 * the real Agent SDK does — the iterator rejects with an AbortError when the
 * query is closed. Needed to exercise promote, which interrupts the in-flight
 * turn (spec/04 ## Message queueing § Promote).
 */
function abortableGatedBackend() {
  const gates: Array<() => void> = [];
  const prompts: string[] = [];
  const backend: SdkBackend = {
    async *run(opts): AsyncIterable<{ type: string; [k: string]: unknown }> {
      prompts.push(opts.prompt);
      await new Promise<void>((resolve, reject) => {
        gates.push(resolve);
        opts.abortController?.signal.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
      yield { type: 'result', sessionId: 'sess' };
      yield { type: 'assistant', content: `reply:${opts.prompt}`, sessionId: 'sess' };
    },
  };
  const releaseNext = (): void => {
    const g = gates.shift();
    if (g) g();
  };
  return { backend, prompts, releaseNext };
}

function setup(backend: SdkBackend, extra: Partial<HostOptions> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'patch-queue-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-qfolder-')));
  mkdirSync(folder, { recursive: true });
  const events: WireEvent[] = [];
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: backend,
    accountService: fakeAccountService(),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
    ...extra,
  });
  return { daemon, events, folder };
}

const tick = (ms = 15): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Poll until `cond` holds. The pump chains several microtask hops per turn
 * (settle -> drain -> OAuth gate -> SDK), so a fixed sleep is a race on a loaded
 * box: it fails the PROGRESS assertion ("the next turn really started") rather
 * than the invariant under test. Waiting for the condition also gives a
 * regression more time to emit the frame it must not emit, not less.
 */
const waitFor = (cond: () => boolean, ms = 3000): Promise<void> =>
  new Promise((resolve, reject) => {
    const start = Date.now();
    const poll = (): void => {
      if (cond()) return resolve();
      if (Date.now() - start > ms) return reject(new Error('waitFor: condition never held'));
      setTimeout(poll, 5);
    };
    poll();
  });

describe('message queueing (spec/04)', () => {
  it('idle input still runs immediately and is NOT announced as queued', async () => {
    const g = gatedBackend();
    const { daemon, events, folder } = setup(g.backend);
    const chatId = await daemon.spawner.spawn({ folder });
    void daemon.pump.sendInput({ chatId, message: 'solo', localId: 'L1' });
    await tick();
    expect(g.prompts).toEqual(['solo']);
    expect(events.filter((e) => e.type === 'host.queue_input')).toHaveLength(0);
    g.releaseNext();
    await tick();
  });

  // spec/09 § A turn the user stopped. The server withholds the "<chat>
  // finished" notification on the settling frame's own `stoppedBy`, and this
  // is why it cannot use `chat.stopped` instead: on a bare stop the settling
  // `chat.state{idle}` is emitted by `runQuery`'s aborted branch and the stop is
  // announced afterwards, by the other awaiter of the same run. The order is the
  // opposite of the promote case above, so no ordering rule covers both.
  it('a bare stop settles idle carrying stoppedBy, and announces the stop after it', async () => {
    const g = abortableGatedBackend();
    const { daemon, events, folder } = setup(g.backend);
    const chatId = await daemon.spawner.spawn({ folder });

    void daemon.pump.sendInput({ chatId, message: 'one', localId: 'L1' });
    await tick();
    const mark = events.length;
    await daemon.stopChat(chatId, 'user');
    await waitFor(() => daemon.chatState.get(chatId)?.activity === 'idle');

    const settled = asServerSees(events, mark).filter(
      (e) => e.type === 'chat.state' && (e as { activity: string }).activity === 'idle',
    );
    expect(settled).toHaveLength(1);
    expect((settled[0] as { stoppedBy?: string }).stoppedBy).toBe('user');

    // The frame that settles the turn reaches the server before the stop is announced.
    const stoppedAt = events.findIndex((e, i) => i >= mark && e.type === 'chat.stopped');
    expect(stoppedAt).toBeGreaterThan(mark);
    expect(
      asServerSees(events.slice(0, stoppedAt), mark).some(
        (e) => (e as { activity: string }).activity === 'idle',
      ),
    ).toBe(true);
  });

  // The flag belongs to the stopped TURN. A promote stops one turn precisely so
  // the next can run, and that next turn finishes for real — its settling frame
  // must say so or the user loses the notification they were waiting for.
  // A stop followed by fresh messages must run them — not leave them QUEUED
  // forever behind a turn that is already dead.
  it('messages sent right after a bare stop run, however the stop races the send', async () => {
    for (const awaitStop of [true, false]) {
      const g = abortableGatedBackend();
      const { daemon, folder } = setup(g.backend);
      const chatId = await daemon.spawner.spawn({ folder });

      void daemon.pump.sendInput({ chatId, message: 'one', localId: 'L1' });
      await tick();
      const stopping = daemon.stopChat(chatId, 'user');
      if (awaitStop) await stopping;
      void daemon.pump.sendInput({ chatId, message: 'two', localId: 'L2' });
      void daemon.pump.sendInput({ chatId, message: 'three', localId: 'L3' });
      await waitFor(() => g.prompts.length >= 2);
      expect(g.prompts[1]).toBe('two');
      g.releaseNext(); // stale gate of the aborted turn
      g.releaseNext();
      await waitFor(() => g.prompts.length === 3);
      g.releaseNext();
      await waitFor(() => daemon.chatState.get(chatId)?.activity === 'idle');
      await stopping;
    }
  });

  // The server holds messages queued behind a chat it believes is running, and
  // releases them only on an idle report. A host that is already idle has nothing
  // to abort, so a stop used to say nothing at all — and a server that was wrong
  // about the chat being busy kept those messages QUEUED forever. Stop on an idle
  // chat re-reports idle so the server can reconcile.
  it('stop on a chat that is already idle re-reports idle, so a server queue behind it can release', async () => {
    const g = gatedBackend();
    const { daemon, events, folder } = setup(g.backend);
    const chatId = await daemon.spawner.spawn({ folder });
    expect(daemon.chatState.get(chatId)?.activity).toBe('idle');

    const mark = events.length;
    await daemon.stopChat(chatId, 'user');

    const idle = asServerSees(events, mark).filter(
      (e) => e.type === 'chat.state' && (e as { activity: string }).activity === 'idle',
    );
    expect(idle).toHaveLength(1);
    expect(events.slice(mark).some((e) => e.type === 'chat.stopped')).toBe(false);
  });

  it('still announces the stop when there is no queue to drain', async () => {
    const g = abortableGatedBackend();
    const { daemon, events, folder } = setup(g.backend);
    const chatId = await daemon.spawner.spawn({ folder });

    void daemon.pump.sendInput({ chatId, message: 'one', localId: 'L1' });
    await tick();
    await daemon.stopChat(chatId, 'user');
    await tick();

    expect(events.filter((e) => e.type === 'chat.stopped')).toHaveLength(1);
  });

  // Preserved behaviour: a BARE stop — the user pressed stop with nothing queued
  // behind it — still settles the chat to idle immediately. the user's report is
  // specifically about interruption-by-new-message; a stop with an empty queue
  // has no turn to hand `running` on to, and the composer must reopen.
  it('a user stop still settles the chat to idle', async () => {
    const g = abortableGatedBackend();
    const { daemon, events, folder } = setup(g.backend);
    const chatId = await daemon.spawner.spawn({ folder });

    void daemon.pump.sendInput({ chatId, message: 'one', localId: 'L1' });
    await tick();
    await daemon.stopChat(chatId, 'user');
    await tick();

    expect(daemon.chatState.get(chatId)?.activity).toBe('idle');
    expect(
      asServerSees(events).some(
        (e) => e.type === 'chat.state' && (e as { activity: string }).activity === 'idle',
      ),
    ).toBe(true);
  });

  // Preserved behaviour: a turn refused at the OAuth gate is not a turn the
  // queue can fix — the next queued turn will be refused too. It settles idle
  // immediately so the composer reopens and the refusal is visible.
  it('an OAuth-refused turn settles to idle even with turns still queued behind it', async () => {
    const g = gatedBackend();
    let calls = 0;
    const { daemon, folder } = setup(g.backend, {
      accountService: fakeAccountService({
        resolveCredential: async () => {
          calls += 1;
          if (calls >= 2) return { ok: false as const, reason: 'no credential' };
          return { ok: true as const, accessToken: 'fake-token' };
        },
      }),
    });
    const chatId = await daemon.spawner.spawn({ folder });

    void daemon.pump.sendInput({ chatId, message: 'one', localId: 'L1' });
    await tick();
    void daemon.pump.sendInput({ chatId, message: 'two', localId: 'L2' }); // queued
    void daemon.pump.sendInput({ chatId, message: 'three', localId: 'L3' }); // queued
    await tick();

    g.releaseNext(); // turn 1 settles holding `running`; turn 2 is refused
    await tick();

    expect(daemon.chatState.get(chatId)?.activity).toBe('idle');
    expect(g.prompts).toEqual(['one']); // neither refused turn reached the SDK
  });
});

// ===========================================================================
// Todoist 6hRRvVhx8v6wVvwc: "stop should stop the ai response. not cancel
// any pending messages. they go through".
//
// The drain has always behaved: `stopChat` aborts only the in-flight turn's
// AbortController and never touches `turnQueues`. Nothing above pins THAT as
// the contract though — the cases above pin idle-blinking and stop ORDERING,
// and every one of them would still pass if a stop quietly emptied the queue
// after the turns they assert on. These are the regression tests for the
// promise itself, so a future "tidy up the queue on stop" cannot land quietly.
//
// NOTE on `abortableGatedBackend`: an aborted turn's gate is REJECTED but never
// shifted off `gates`, so it stays at the head as a dead entry. Every stop
// therefore costs one extra `releaseNext()` before the next live turn's gate is
// reached — `releaseStale()` below names that, rather than leaving a bare
// double-release for the next reader to mis-diagnose as a flake.
// ===========================================================================
describe('a stop keeps the queue (spec/04 ## Message queueing)', () => {
  it('a bare stop interrupts ONLY the running turn — every queued turn still runs, in order', async () => {
    const g = abortableGatedBackend();
    const releaseStale = g.releaseNext;
    const { daemon, events, folder } = setup(g.backend);
    const chatId = await daemon.spawner.spawn({ folder });

    void daemon.pump.sendInput({ chatId, message: 'one', localId: 'L1' }); // runs, blocks
    await tick();
    void daemon.pump.sendInput({ chatId, message: 'two', localId: 'L2' }); // queued
    void daemon.pump.sendInput({ chatId, message: 'three', localId: 'L3' }); // queued
    await waitFor(() => events.filter((e) => e.type === 'host.queue_input').length === 2);
    expect(g.prompts).toEqual(['one']);

    await daemon.stopChat(chatId, 'user');

    // The stop did not take the queue with it: 'two' starts on its own.
    await waitFor(() => g.prompts.length === 2);
    releaseStale(); // the aborted 'one' gate
    g.releaseNext(); // 'two' settles
    await waitFor(() => g.prompts.length === 3);
    g.releaseNext(); // 'three' settles
    await waitFor(() => daemon.chatState.get(chatId)?.activity === 'idle');

    expect(g.prompts).toEqual(['one', 'two', 'three']);
    // One stop, for the one turn it interrupted.
    expect(events.filter((e) => e.type === 'chat.stopped')).toHaveLength(1);
  });

  it('a stop does not poison the chat against LATER input either — a message sent after it still queues and runs', async () => {
    const g = abortableGatedBackend();
    const releaseStale = g.releaseNext;
    const { daemon, events, folder } = setup(g.backend);
    const chatId = await daemon.spawner.spawn({ folder });

    void daemon.pump.sendInput({ chatId, message: 'one', localId: 'L1' });
    await tick();
    void daemon.pump.sendInput({ chatId, message: 'two', localId: 'L2' }); // queued
    await waitFor(() => events.some((e) => e.type === 'host.queue_input'));

    await daemon.stopChat(chatId, 'user');
    // 'two' is now the running turn; queue a third behind it.
    await waitFor(() => g.prompts.length === 2);
    void daemon.pump.sendInput({ chatId, message: 'three', localId: 'L3' });
    await waitFor(() => events.filter((e) => e.type === 'host.queue_input').length === 2);

    releaseStale(); // the aborted 'one' gate
    g.releaseNext(); // 'two' settles
    await waitFor(() => g.prompts.length === 3);
    g.releaseNext(); // 'three' settles
    await waitFor(() => daemon.chatState.get(chatId)?.activity === 'idle');
    expect(g.prompts).toEqual(['one', 'two', 'three']);
  });

  it('stopping a turn that is itself draining the queue leaves the REST of the queue intact', async () => {
    // Stop pressed twice over one drain — each stop takes exactly one turn.
    const g = abortableGatedBackend();
    const { daemon, events, folder } = setup(g.backend);
    const chatId = await daemon.spawner.spawn({ folder });

    void daemon.pump.sendInput({ chatId, message: 'one', localId: 'L1' });
    await tick();
    void daemon.pump.sendInput({ chatId, message: 'two', localId: 'L2' });
    void daemon.pump.sendInput({ chatId, message: 'three', localId: 'L3' });
    await waitFor(() => events.filter((e) => e.type === 'host.queue_input').length === 2);

    await daemon.stopChat(chatId, 'user'); // kills 'one'
    await waitFor(() => g.prompts.length === 2);
    await daemon.stopChat(chatId, 'user'); // kills 'two' — mid-drain
    await waitFor(() => g.prompts.length === 3); // 'three' still ran

    g.releaseNext(); // aborted 'one' gate
    g.releaseNext(); // aborted 'two' gate
    g.releaseNext(); // 'three' settles
    await waitFor(() => daemon.chatState.get(chatId)?.activity === 'idle');
    expect(g.prompts).toEqual(['one', 'two', 'three']);
    expect(events.filter((e) => e.type === 'chat.stopped')).toHaveLength(2);
  });
});

// ===========================================================================
// The other half of the same promise, and the one that was actually broken: a
// turn parked on a permission request is suspended INSIDE `canUseTool`, on a
// host-side promise the SDK is awaiting. Aborting the query does not reach
// it, so `stopChat` used to hang on its own `await run`, `chat.stopped` was
// never announced, the chat sat in `awaiting-permission`, and every queued turn
// waited out the request's expiry window — a minute for a question, an HOUR for
// a tool approval — before it could run. Stop looked like it did nothing and
// the pending messages did not go through.
//
// Driven against the mock backend, whose `[[ask-user-question]]` and
// `[[bash-permission]]` triggers await `onPermissionRequest` exactly as the real
// SDK's `canUseTool` does, so the turn really is blocked while the test stops.
// ===========================================================================
describe('a stop ends a turn parked on a permission request (spec/04 ## Message queueing)', () => {
  const setupMock = () =>
    setup(createMockSdkBackend(), {
      // The mode the mock blocks an ordinary Bash call under.
      permissionModeDefault: 'default',
    });
  const responses = (events: WireEvent[]) =>
    events.filter((e) => e.type === 'chat.permission_response') as unknown as Array<{
      requestId: string;
      decision?: string;
    }>;
  const assistantText = (events: WireEvent[]) =>
    (
      events.filter(
        (e) => e.type === 'chat.message' && e.role === 'assistant',
      ) as unknown as Array<{
        content: string;
      }>
    ).map((e) => e.content);

  it('stops a turn parked on a QUESTION, and the queued message then goes through', async () => {
    const { daemon, events, folder } = setupMock();
    const chatId = await daemon.spawner.spawn({ folder, prompt: '[[ask-user-question]]' });
    await waitFor(() => events.some((e) => e.type === 'chat.permission_request'));
    expect(daemon.chatState.get(chatId)?.activity).toBe('awaiting-permission');

    // Queued behind the parked turn, the way type-ahead always is.
    void daemon.pump.sendInput({ chatId, message: 'carry on then', localId: 'L2' });
    await waitFor(() => events.some((e) => e.type === 'host.queue_input'));

    // Must RESOLVE — it hung here, which is why Stop read as doing nothing.
    await daemon.stopChat(chatId, 'user');

    expect(events.filter((e) => e.type === 'chat.stopped')).toHaveLength(1);
    expect(responses(events).map((r) => r.decision)).toEqual(['deny']);
    await waitFor(() => assistantText(events).includes('[mock] echo: carry on then'));
    await waitFor(() => daemon.chatState.get(chatId)?.activity === 'idle');
    expect(daemon.permissions.pendingFor(chatId)).toBeUndefined();
  });

  it('stops a turn parked on a TOOL APPROVAL too — a stop is not selective', async () => {
    // Unlike a typed message, which decides only a question: a stop ends the
    // whole turn, so whatever it was paused on goes with it. Left pending, this
    // one held the queue for the approval's full hour.
    const { daemon, events, folder } = setupMock();
    const chatId = await daemon.spawner.spawn({ folder, prompt: '[[bash-permission]]' });
    await waitFor(() => events.some((e) => e.type === 'chat.permission_request'));

    void daemon.pump.sendInput({ chatId, message: 'never mind', localId: 'L2' });
    await waitFor(() => events.some((e) => e.type === 'host.queue_input'));

    await daemon.stopChat(chatId, 'user');

    expect(responses(events).map((r) => r.decision)).toEqual(['deny']);
    await waitFor(() => assistantText(events).includes('[mock] echo: never mind'));
    await waitFor(() => daemon.chatState.get(chatId)?.activity === 'idle');
    expect(daemon.permissions.pendingFor(chatId)).toBeUndefined();
  });

  it('tells the AGENT the turn was stopped, not that the call was refused', async () => {
    const { daemon, events, folder } = setupMock();
    const chatId = await daemon.spawner.spawn({ folder, prompt: '[[bash-permission]]' });
    await waitFor(() => events.some((e) => e.type === 'chat.permission_request'));

    await daemon.stopChat(chatId, 'user');
    await waitFor(() => events.some((e) => e.type === 'chat.tool_result'));

    const result = events.find((e) => e.type === 'chat.tool_result') as { result: unknown };
    expect(String(result.result)).toBe(PERMISSION_STOPPED_MESSAGE);
  });

  it('a BARE stop on a parked turn still settles the chat and clears the card', async () => {
    const { daemon, events, folder } = setupMock();
    const chatId = await daemon.spawner.spawn({ folder, prompt: '[[ask-user-question]]' });
    await waitFor(() => events.some((e) => e.type === 'chat.permission_request'));

    await daemon.stopChat(chatId, 'user');

    expect(events.filter((e) => e.type === 'chat.stopped')).toHaveLength(1);
    await waitFor(() => daemon.chatState.get(chatId)?.activity === 'idle');
    expect(daemon.permissions.pendingFor(chatId)).toBeUndefined();
  });

  it('promoting a queued turn past a parked one works too — it is the same stop', async () => {
    // The user-reachable version of the case above: the ↑ on a queued message
    // (spec/04 § Promote) goes through `stopChat`, so a chat parked on a
    // question swallowed the promote exactly as it swallowed a stop, and the
    // queued turn the user was pushing sat there doing nothing.
    const { daemon, events, folder } = setupMock();
    const chatId = await daemon.spawner.spawn({ folder, prompt: '[[ask-user-question]]' });
    await waitFor(() => events.some((e) => e.type === 'chat.permission_request'));

    void daemon.pump.sendInput({ chatId, message: 'do this instead', localId: 'L2' });
    await waitFor(() => events.some((e) => e.type === 'host.queue_input'));

    await daemon.promoteInput(chatId, 'L2');

    await waitFor(() => assistantText(events).includes('[mock] echo: do this instead'));
    await waitFor(() => daemon.chatState.get(chatId)?.activity === 'idle');
    expect(daemon.permissions.pendingFor(chatId)).toBeUndefined();
  });

  it('a stop on a chat with nothing pending resolves no permission at all', async () => {
    const { daemon, events, folder } = setupMock();
    const chatId = await daemon.spawner.spawn({ folder });
    await waitFor(() => daemon.chatState.get(chatId)?.activity === 'idle');

    await daemon.stopChat(chatId, 'user'); // idle: a complete no-op
    expect(responses(events)).toHaveLength(0);
    expect(events.filter((e) => e.type === 'chat.stopped')).toHaveLength(0);
  });
});

describe('a busy host hands a message back instead of queueing it', () => {
  it('sends it to the server as host.queue_input and does not run it', async () => {
    const g = gatedBackend();
    const { daemon, events, folder } = setup(g.backend, {});
    const chatId = await daemon.spawner.spawn({ folder });
    void daemon.pump.sendInput({ chatId, message: 'one', localId: 'L1' });
    await tick();
    void daemon.pump.sendInput({ chatId, message: 'two', localId: 'L2' });
    await waitFor(() => events.some((e) => e.type === 'host.queue_input'));
    expect(g.prompts).toEqual(['one']);
    expect(events.some((e) => e.type === 'chat.queued')).toBe(false);
  });

  it('runs what the server hands over one at a time, in order', async () => {
    const g = gatedBackend();
    const { daemon, folder } = setup(g.backend, {});
    const chatId = await daemon.spawner.spawn({ folder });
    void daemon.pump.sendInput({ chatId, message: 'one', localId: 'L1' });
    await tick();
    void daemon.pump.sendInput({ chatId, message: 'two', localId: 'L2' });
    void daemon.pump.sendInput({ chatId, message: 'three', localId: 'L3' });
    await tick(50);
    expect(g.prompts).toEqual(['one']);
    g.releaseNext();
    await waitFor(() => g.prompts.length === 2);
    g.releaseNext();
    await waitFor(() => g.prompts.length === 3);
    g.releaseNext();
    await waitFor(() => daemon.chatState.get(chatId)?.activity === 'idle');
    expect(g.prompts).toEqual(['one', 'two', 'three']);
  });

  it('promoteInput interrupts the running turn so the next one can run', async () => {
    const g = abortableGatedBackend();
    const { daemon, events, folder } = setup(g.backend, {});
    const chatId = await daemon.spawner.spawn({ folder });
    void daemon.pump.sendInput({ chatId, message: 'one', localId: 'L1' });
    await tick();
    void daemon.pump.sendInput({ chatId, message: 'two', localId: 'L2' });
    await waitFor(() => events.some((e) => e.type === 'host.queue_input'));
    await daemon.promoteInput(chatId);
    await waitFor(() => g.prompts.length === 2);
    expect(g.prompts).toEqual(['one', 'two']);
    expect(events.filter((e) => e.type === 'chat.stopped')).toHaveLength(1);
  });
});
