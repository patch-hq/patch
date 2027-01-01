// patch_delegate — the durable subagent primitive (spec/06 § Cross-chat
// tools, spec/02 § Native subagent dispatch). Exercises the Daemon-level API
// (`createDelegate`/`listDelegates`/`stopDelegate`) directly, the same way
// cross-chat-tools.test.ts exercises patch_spawn/patch_watch, since a
// delegate is built into chatRunner.ts rather than a separate scheduler
// class: it IS an ordinary chat, carrying `meta.subagent`, so restart-resume
// and parallelism fall out of the ordinary chat machinery rather than being
// delegate-specific code paths worth re-testing here (see the "restart"
// describe block below for what that leaves to verify directly).

import type { WakeScheduler } from '../src/wake.js';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { editPrompts, resetPrompts } from './helpers/promptEdits.js';

afterEach(resetPrompts);
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { SUBAGENT_REPLY_INSTRUCTION } from '../src/chat/delegates.js';
import { SUBAGENT_PERMISSION_DENIED_MESSAGE } from '../src/chat/permissionPolicy.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { type SdkBackend } from '../src/sdkBackend.js';
import { RecordImport } from '../src/recordImport.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });

function setup(extra: Record<string, unknown> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'patch-delegate-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-delegate-folder-')));
  mkdirSync(folder, { recursive: true });
  const metaStore = createMetaStore(home);
  const events: WireEvent[] = [];
  const sdk = createMockSdkBackend();
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: withSessions(sdk),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
    discoverMcpServers: () => [],
    ...extra,
  });
  return { daemon, sdk, events, home, folder, metaStore };
}

async function flushUntil(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('flushUntil: condition never became true');
    await new Promise((r) => setTimeout(r, 10));
  }
}

function messagesOn(events: WireEvent[], chatId: string) {
  return events.filter(
    (e): e is Extract<WireEvent, { type: 'chat.message' }> =>
      e.type === 'chat.message' && e.chatId === chatId,
  );
}

/** The chat's running list as the last `chat.running` showed it. */
function shownRunning(events: WireEvent[], chatId: string) {
  return (
    events
      .filter(
        (e): e is Extract<WireEvent, { type: 'chat.running' }> =>
          e.type === 'chat.running' && e.chatId === chatId,
      )
      .at(-1)?.items ?? []
  );
}

describe('patch_delegate', () => {
  it("leaves a child automatic whatever its parent is pinned to: a pin is only ever a person's choice for that chat", async () => {
    const { daemon, sdk, folder } = setup();
    const spawned: Array<{ preferredAccountId?: string; subagent?: unknown }> = [];
    const realSpawn = daemon.spawner.spawn.bind(daemon.spawner);
    daemon.spawner.spawn = ((req) => {
      spawned.push(req);
      return realSpawn(req);
    }) as typeof daemon.spawner.spawn;
    const pinned = await daemon.spawner.spawn({ folder, preferredAccountId: 'acc-2' });
    const free = await daemon.spawner.spawn({ folder });
    sdk.enqueue([{ type: 'assistant', content: 'ok' }, { type: 'result' }]);
    await daemon.delegates.prepare({ parentChatId: pinned, prompt: 'a' }).run();
    sdk.enqueue([{ type: 'assistant', content: 'ok' }, { type: 'result' }]);
    await daemon.delegates.prepare({ parentChatId: free, prompt: 'b' }).run();
    const children = spawned.filter((r) => r.subagent !== undefined);
    expect(children[0]?.preferredAccountId).toBeUndefined();
    expect(children[1]?.preferredAccountId).toBeUndefined();
  });

  it("picks a child's model: explicit > account agentDefaultModel > parent's", async () => {
    const { daemon, sdk, folder } = setup();
    const spawned: Array<{ model?: string; subagent?: unknown }> = [];
    const realSpawn = daemon.spawner.spawn.bind(daemon.spawner);
    daemon.spawner.spawn = ((req) => {
      spawned.push(req);
      return realSpawn(req);
    }) as typeof daemon.spawner.spawn;
    const parent = await daemon.spawner.spawn({ folder, model: 'parent-model' });
    const run = async (model?: string) => {
      sdk.enqueue([{ type: 'assistant', content: 'ok' }, { type: 'result' }]);
      await daemon.delegates
        .prepare({
          parentChatId: parent,
          prompt: 'x',
          ...(model ? { model } : {}),
        })
        .run();
    };
    await run();
    (daemon as unknown as { opts: { agentDefaultModel: () => string } }).opts.agentDefaultModel =
      () => 'agent-model';
    await run();
    await run('explicit-model');
    const children = spawned.filter((r) => r.subagent !== undefined).map((r) => r.model);
    expect(children).toEqual(['parent-model', 'agent-model', 'explicit-model']);
  });

  it("starts a chat an agent spawns on spawnDefaultModel, and the user's on defaultModel", async () => {
    const { daemon, folder } = setup();
    const opts = (
      daemon as unknown as {
        opts: { defaultModel: () => string; spawnDefaultModel?: () => string };
      }
    ).opts;
    opts.defaultModel = () => 'user-model';
    opts.spawnDefaultModel = () => 'spawn-model';
    const modelOf = async (req: { spawnedByChatId?: string; model?: string }) =>
      daemon.chatState.get(await daemon.spawner.spawn({ folder, ...req }))?.model;
    expect(await modelOf({})).toBe('user-model');
    expect(await modelOf({ spawnedByChatId: 'caller' })).toBe('spawn-model');
    expect(await modelOf({ spawnedByChatId: 'caller', model: 'named-model' })).toBe('named-model');
    delete opts.spawnDefaultModel;
    expect(await modelOf({ spawnedByChatId: 'caller' })).toBe('user-model');
  });

  it("locks a child to an explicitly named account, over the parent's own", async () => {
    const { daemon, sdk, folder } = setup();
    const spawned: Array<{ preferredAccountId?: string; subagent?: unknown }> = [];
    const realSpawn = daemon.spawner.spawn.bind(daemon.spawner);
    daemon.spawner.spawn = ((req) => {
      spawned.push(req);
      return realSpawn(req);
    }) as typeof daemon.spawner.spawn;
    const parent = await daemon.spawner.spawn({ folder, preferredAccountId: 'acc-2' });
    sdk.enqueue([{ type: 'assistant', content: 'ok' }, { type: 'result' }]);
    await daemon.delegates
      .prepare({
        parentChatId: parent,
        prompt: 'a',
        preferredAccountId: 'acc-3',
      })
      .run();
    const children = spawned.filter((r) => r.subagent !== undefined);
    expect(children[0]?.preferredAccountId).toBe('acc-3');
  });

  it('records who wrote each side: the parent in the child’s chat, the child in the parent’s', async () => {
    const { daemon, sdk, events, folder } = setup();
    const parentChatId = await daemon.spawner.spawn({ folder, name: 'Garden' });
    sdk.enqueue([{ type: 'assistant', content: 'ok' }, { type: 'result' }]);
    const { id } = await daemon.delegates
      .prepare({ parentChatId, prompt: 'do it', title: 'Digger' })
      .run();
    const asked = (chatId: string) => messagesOn(events, chatId).find((m) => m.role === 'user');
    await flushUntil(() => asked(parentChatId) !== undefined);
    expect(asked(id)?.from).toEqual({ chatId: parentChatId, title: 'Garden' });
    expect(asked(parentChatId)?.line).toEqual({
      type: 'agent_returned',
      title: 'Digger',
      id,
      reply: 'ok',
    });
  });

  it('tells the child its final reply is delivered automatically, and tells no other chat', async () => {
    const { daemon, sdk, events, folder } = setup();
    editPrompts({ 'agent.tools-guidance': 'TOOLS' });
    const runs: Array<{ prompt?: string; toolsPrompt?: string | undefined }> = [];
    const realRun = sdk.run.bind(sdk);
    sdk.run = ((o) => {
      runs.push(o);
      return realRun(o);
    }) as typeof sdk.run;
    const parentChatId = await daemon.spawner.spawn({ folder });
    sdk.enqueue([{ type: 'assistant', content: 'ok' }, { type: 'result' }]);
    await daemon.delegates.prepare({ parentChatId, prompt: 'do it' }).run();
    await flushUntil(() => messagesOn(events, parentChatId).some((m) => m.role === 'user'));
    expect(runs.find((r) => r.prompt === 'do it')?.toolsPrompt).toBe(
      `TOOLS\n\n${SUBAGENT_REPLY_INSTRUCTION}`,
    );
    expect(runs.filter((r) => r.prompt !== 'do it').map((r) => r.toolsPrompt)).not.toContain(
      `TOOLS\n\n${SUBAGENT_REPLY_INSTRUCTION}`,
    );
    expect(SUBAGENT_REPLY_INSTRUCTION).toBe(
      'Your final reply is delivered to the chat that started you automatically.',
    );
  });

  it("records the parent's tool-use id on the subagent and the running item, and omits it when none was given", async () => {
    const { daemon, sdk, folder, metaStore } = setup();
    const parentChatId = await daemon.spawner.spawn({ folder });
    sdk.enqueue([{ type: 'assistant', content: 'ok' }, { type: 'result' }]);
    const { id } = await daemon.delegates
      .prepare({
        parentChatId,
        prompt: 'work',
        callId: 'toolu_abc',
        wait: true,
      })
      .run();
    const other = await daemon.delegates
      .prepare({ parentChatId, prompt: 'more', wait: true })
      .run();
    expect(metaStore.read(id)?.subagent?.callId).toBe('toolu_abc');
    expect(metaStore.read(other.id)?.subagent).not.toHaveProperty('callId');
    const items = daemon.delegates.runningItems(parentChatId);
    expect(items.find((i) => i.id === id)).toMatchObject({ kind: 'agent', callId: 'toolu_abc' });
    expect(items.find((i) => i.id === other.id)).not.toHaveProperty('callId');
  });

  it('uses the given title as the label instead of the prompt', async () => {
    const { daemon, sdk, events, folder } = setup();
    const parentChatId = await daemon.spawner.spawn({ folder });
    sdk.enqueue([{ type: 'assistant', content: 'ok' }, { type: 'result' }]);
    const { id, label } = await daemon.delegates
      .prepare({
        parentChatId,
        prompt: 'You are researching FOLK HISTORY sites and a very long brief follows',
        title: 'Folk history sites',
      })
      .run();
    expect(label).toBe('Folk history sites');
    await flushUntil(() =>
      messagesOn(events, parentChatId).some((m) => m.content.startsWith('[from Folk history')),
    );
    expect(messagesOn(events, parentChatId).find((m) => m.role === 'user')!.content).toBe(
      `[from Folk history sites; agent ${id}] ok`,
    );
  });

  it("delivers the subagent's FULL final reply to the parent as [from <label>], and is an ordinary chat on the wire that names its parent", async () => {
    const { daemon, sdk, events, folder } = setup();
    const parentChatId = await daemon.spawner.spawn({ folder });
    const fullReply =
      'Here is the full multi-sentence result of the research task, which must arrive ' +
      'unabridged — every word of it, not a summary.';
    sdk.enqueue([{ type: 'assistant', content: fullReply }, { type: 'result' }]);

    const { id, label } = await daemon.delegates
      .prepare({
        parentChatId,
        prompt: 'Research the thing and report back in full',
      })
      .run();
    expect(id).not.toBe(parentChatId);

    await flushUntil(() =>
      messagesOn(events, parentChatId).some(
        (m) => m.role === 'user' && m.content.includes(fullReply),
      ),
    );

    const delivered = messagesOn(events, parentChatId).find((m) => m.content.includes(fullReply))!;
    expect(delivered.content).toBe(`[from ${label}; agent ${id}] ${fullReply}`);

    // The subagent is a chat of its own on the wire: announced with its parent, then its entries.
    const own = events.filter((e) => (e as { chatId?: string }).chatId === id);
    expect(own.find((e) => e.type === 'chat.spawned')).toMatchObject({ subagentOf: parentChatId });
    expect(own.find((e) => e.type === 'chat.state')).toMatchObject({
      subagentOf: parentChatId,
      name: label,
    });
    expect(
      own.some(
        (e) =>
          e.type === 'chat.message' &&
          (e as { role?: string; content?: string }).role === 'assistant' &&
          (e as { content?: string }).content === fullReply,
      ),
    ).toBe(true);
    expect(events.some((e) => e.type.startsWith('host.delegate'))).toBe(false);

    const delegates = daemon.delegates.list(parentChatId);
    expect(delegates).toHaveLength(1);
    expect(delegates[0]).toMatchObject({ id, label, status: 'done' });
  });

  it('the subagent backfill reads an old subagent from disk and leaves no subagent chat loaded', async () => {
    const { daemon, sdk, folder, home, metaStore } = setup();
    const parentChatId = await daemon.spawner.spawn({ folder });
    sdk.enqueue([{ type: 'assistant', content: 'the old answer' }, { type: 'result' }]);
    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'look into it' }).run();
    await flushUntil(() => daemon.delegates.list(parentChatId)[0]?.status === 'done');
    daemon.shutdown();

    // A later start of the host: the finished subagent has no work, so it is
    // not loaded.
    const later = new Daemon({
      hostId: 'd1',
      metaStore,
      sdkBackend: createMockSdkBackend(),
      ...withAvailability(fakeAccountService()),
      emit: () => undefined,
      logger: silent,
      now: () => 1_700_000_000_000,
      discoverClaudeMcpServers: () => [],
    });
    later.startup.hydrate();
    expect(later.chatState.loaded(id)).toBeUndefined();

    const sent: WireEvent[] = [];
    const imp = new RecordImport({
      path: join(home, 'delegate-record-import.json'),
      logger: silent,
      listChats: () => later.delegates.ids(),
      recordOf: (chatId) => later.chatEvents.delegateRecordForImport(chatId),
      send: (e) => sent.push(e),
      defer: (fn) => fn(),
    });
    imp.start();
    const frame = sent[0] as Extract<WireEvent, { type: 'host.record_import' }>;
    expect(frame).toMatchObject({ chatId: id, done: true });
    expect(
      frame.events.some(
        (e) =>
          e.type === 'chat.message' && (e as { content?: string }).content === 'the old answer',
      ),
    ).toBe(true);
    imp.onAck(id);
    expect(imp.isComplete()).toBe(true);
    // Nothing the backfill touched stays held by the host.
    expect(later.chatState.loaded(id)).toBeUndefined();
    expect(later.chatState.list().some((c) => c.subagent !== undefined)).toBe(false);
  });

  it('delivers the reply when the stream stays open after the result (a detached background process)', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-delegate-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-delegate-folder-')));
    const events: WireEvent[] = [];
    const sdk: SdkBackend = {
      ...createMockSdkBackend(),
      // The result lands, then the stream never closes — as when a command the
      // agent detached keeps the process's pipes open.
      async *run(opts) {
        yield { type: 'assistant', content: 'started the run, waiting', sessionId: 's1' };
        yield { type: 'result', sessionId: 's1' };
        await new Promise<void>((resolve) =>
          opts.abortController.signal.addEventListener('abort', () => resolve()),
        );
      },
    };
    let id = 0;
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions(sdk),
      ...withAvailability(fakeAccountService()),
      emit: (e) => events.push(e),
      logger: silent,
      now: () => 1_700_000_000_000,
      generateChatId: () => `chat-${++id}`,
      discoverMcpServers: () => [],
    });
    const parentChatId = await daemon.spawner.spawn({ folder });
    const { id: childId } = await daemon.delegates
      .prepare({ parentChatId, prompt: 'long run' })
      .run();
    await flushUntil(() =>
      messagesOn(events, parentChatId).some(
        (m) => m.role === 'user' && m.content.includes('started the run, waiting'),
      ),
    );
    expect(daemon.delegates.list(parentChatId)[0]).toMatchObject({ id: childId, status: 'done' });
    await daemon.stopChat(childId, 'user');
  });

  it('isSubagent is true for a delegate chat (live or finished) and false for ordinary and unknown chats', async () => {
    const { daemon, sdk, events, folder } = setup();
    const parentChatId = await daemon.spawner.spawn({ folder });
    sdk.enqueue([{ type: 'assistant', content: 'done' }, { type: 'result' }]);
    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'Do a thing' }).run();
    expect(daemon.delegates.isDelegate(id)).toBe(true);
    await flushUntil(() =>
      messagesOn(events, parentChatId).some((m) => m.content.includes('done')),
    );
    expect(daemon.delegates.isDelegate(id)).toBe(true);
    expect(daemon.delegates.isDelegate(parentChatId)).toBe(false);
    expect(daemon.delegates.isDelegate('pending-spawn')).toBe(false);
  });

  it('delivers an unrecoverable turn failure as a FAILED message, never silently', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-delegate-fail-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-delegate-fail-folder-')));
    mkdirSync(folder, { recursive: true });
    const events: WireEvent[] = [];
    const failing: SdkBackend = withSessions({
      async *run(): AsyncIterable<never> {
        throw new Error('session not found'); // terminal, non-retrying (isSessionInvalid)
      },
    });
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions(failing),
      ...withAvailability(fakeAccountService()),
      emit: (e) => events.push(e),
      logger: silent,
      now: () => 1_700_000_000_000,
      generateChatId: (() => {
        let n = 0;
        return () => `fail-${++n}`;
      })(),
      discoverMcpServers: () => [],
    });
    const parentChatId = await daemon.spawner.spawn({ folder });

    const { id, label } = await daemon.delegates
      .prepare({
        parentChatId,
        prompt: 'this will fail',
      })
      .run();

    await flushUntil(() =>
      messagesOn(events, parentChatId).some(
        (m) => m.role === 'user' && m.content.includes('FAILED'),
      ),
    );
    const delivered = messagesOn(events, parentChatId).find((m) => m.content.includes('FAILED'))!;
    expect(delivered.content).toContain(`[from ${label}; agent `);
    expect(delivered.content).toContain('FAILED');

    expect(daemon.delegates.list(parentChatId)).toEqual([
      expect.objectContaining({ id, status: 'failed' }),
    ]);
  });

  it('delivers the final reply of a later turn a settled subagent runs (woken by something other than its parent)', async () => {
    const { daemon, sdk, events, folder } = setup();
    const parentChatId = await daemon.spawner.spawn({ folder });
    sdk.enqueue([{ type: 'assistant', content: 'interim: still working' }, { type: 'result' }]);
    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'long job' }).run();
    await flushUntil(() =>
      messagesOn(events, parentChatId).some((m) => m.content.includes('interim: still working')),
    );

    // A background job the child started finishes and wakes it; it posts the final report.
    sdk.enqueue([{ type: 'assistant', content: 'FINAL REPORT' }, { type: 'result' }]);
    await daemon.intake.sendInput({
      chatId: id,
      message: 'job finished',
      localId: 'wake-1',
      origin: 'machine',
    });

    await flushUntil(() =>
      messagesOn(events, parentChatId).some((m) => m.content.includes('FINAL REPORT')),
    );
    expect(daemon.delegates.list(parentChatId)[0]).toMatchObject({ id, status: 'done' });
  });

  it('a child that ends a turn with a wake armed is not done: only its final report reaches the parent', async () => {
    const { daemon, sdk, events, folder } = setup();
    const parentChatId = await daemon.spawner.spawn({ folder });
    const wake = (daemon as unknown as { wake: { peek(id: string): unknown } }).wake;
    const spy = vi.spyOn(wake, 'peek').mockReturnValue({} as never);
    sdk.enqueue([{ type: 'assistant', content: 'still waiting' }, { type: 'result' }]);
    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'long job' }).run();
    await new Promise((r) => setTimeout(r, 300));
    expect(daemon.delegates.list(parentChatId)[0]).toMatchObject({ id, status: 'running' });
    expect(messagesOn(events, parentChatId).some((m) => m.content.includes('still waiting'))).toBe(
      false,
    );

    spy.mockReturnValue(null);
    sdk.enqueue([{ type: 'assistant', content: 'FINAL REPORT' }, { type: 'result' }]);
    await daemon.intake.sendInput({
      chatId: id,
      message: 'wake',
      localId: 'w1',
      origin: 'machine',
    });
    await flushUntil(() =>
      messagesOn(events, parentChatId).some((m) => m.content.includes('FINAL REPORT')),
    );
    expect(daemon.delegates.list(parentChatId)[0]).toMatchObject({ id, status: 'done' });
  });

  it('does not deliver the same reply twice when a settled subagent is woken and says nothing new', async () => {
    const { daemon, sdk, events, folder } = setup();
    const parentChatId = await daemon.spawner.spawn({ folder });
    sdk.enqueue([{ type: 'assistant', content: 'ONLY REPORT' }, { type: 'result' }]);
    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'job' }).run();
    await flushUntil(() =>
      messagesOn(events, parentChatId).some((m) => m.content.includes('ONLY REPORT')),
    );

    // Something wakes the finished child; its turn adds no assistant message.
    sdk.enqueue([{ type: 'result' }]);
    await daemon.intake.sendInput({
      chatId: id,
      message: 'ping',
      localId: 'wake-x',
      origin: 'machine',
    });
    await new Promise((r) => setTimeout(r, 300));

    const delivered = messagesOn(events, parentChatId).filter(
      (m) =>
        m.role === 'user' && m.content.startsWith('[from') && m.content.includes('ONLY REPORT'),
    );
    expect(delivered).toHaveLength(1);
  });

  it('runs several delegates from the same parent in parallel, each delivering independently', async () => {
    const { daemon, sdk, events, folder } = setup();
    const parentChatId = await daemon.spawner.spawn({ folder });
    sdk.enqueue([{ type: 'assistant', content: 'result one' }, { type: 'result' }]);
    sdk.enqueue([{ type: 'assistant', content: 'result two' }, { type: 'result' }]);

    const [a, b] = await Promise.all([
      daemon.delegates.prepare({ parentChatId, prompt: 'task A' }).run(),
      daemon.delegates.prepare({ parentChatId, prompt: 'task B' }).run(),
    ]);
    expect(a.id).not.toBe(b.id);

    await flushUntil(
      () =>
        messagesOn(events, parentChatId).some((m) => m.content.includes('result one')) &&
        messagesOn(events, parentChatId).some((m) => m.content.includes('result two')),
    );

    const statuses = daemon.delegates.list(parentChatId).map((d) => d.status);
    expect(statuses).toEqual(['done', 'done']);
  });

  /** A backend whose run() hangs until the turn is aborted — deterministically
   *  "running" for as long as the test needs, no timing race against the mock's
   *  normal (near-instant) completion. */
  function hangingBackend(): SdkBackend {
    return withSessions({
      async *run(opts): AsyncIterable<never> {
        await new Promise<void>((_resolve, reject) => {
          opts.abortController.signal.addEventListener(
            'abort',
            () => {
              const e = new Error('Request was aborted');
              e.name = 'AbortError';
              reject(e);
            },
            { once: true },
          );
        });
      },
    });
  }

  function setupHanging(extra: Record<string, unknown> = {}) {
    const home = mkdtempSync(join(tmpdir(), 'patch-delegate-hang-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-delegate-hang-folder-')));
    mkdirSync(folder, { recursive: true });
    const events: WireEvent[] = [];
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: hangingBackend(),
      ...withAvailability(fakeAccountService()),
      emit: (e) => events.push(e),
      logger: silent,
      now: () => 1_700_000_000_000,
      generateChatId: (() => {
        let n = 0;
        return () => `hang-${++n}`;
      })(),
      discoverMcpServers: () => [],
      ...extra,
    });
    return { daemon, events, folder };
  }

  it('restates a live subagent with its last activity as the clock moves, quiet since start otherwise', async () => {
    const events: WireEvent[] = [];
    let clock = 1_700_000_000_000;
    const daemon = new Daemon({
      runningQuietMs: 20,
      hostId: 'd1',
      metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-delegate-act-'))),
      sdkBackend: hangingBackend(),
      ...withAvailability(fakeAccountService()),
      emit: (e) => events.push(e),
      logger: silent,
      now: () => clock,
      generateChatId: (() => {
        let n = 0;
        return () => `act-${++n}`;
      })(),
      discoverMcpServers: () => [],
    });
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-delegate-act-folder-')));
    const parentChatId = await daemon.spawner.spawn({ folder });
    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'a slow task' }).run();
    const agent = () => shownRunning(events, parentChatId).find((i) => i.id === id)!;
    expect(agent().lastActivityAt).toBe(agent().startedAt);

    // The subagent produces something later: the list restates it.
    clock += 90_000;
    daemon.delegates.noteActivity(id);
    await flushUntil(() => agent().lastActivityAt === clock);
    expect(agent()).toMatchObject({ kind: 'agent', status: 'running' });
    await daemon.stopChat(parentChatId, 'user');
  });

  it('patch_delegate_stop stops a running subagent and delivers nothing for it', async () => {
    const { daemon, events, folder } = setupHanging();
    const parentChatId = await daemon.spawner.spawn({ folder });

    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'a slow task' }).run();
    // Allow the in-flight SDK run to actually reach the hanging backend's
    // await before stopping it, same as chatRunner.test.ts's "allow the
    // in-flight SDK run to flush" — otherwise stopChat's running-turn
    // check can race the fire-and-forget prompt kickoff.
    await new Promise((r) => setTimeout(r, 20));
    expect(daemon.delegates.list(parentChatId)[0]?.status).toBe('running');

    const stopped = await daemon.delegates.stop(parentChatId, id);
    expect(stopped).toBe(true);

    expect(daemon.delegates.list(parentChatId)).toEqual([
      expect.objectContaining({ id, status: 'stopped' }),
    ]);
    // A stop is never reported as a result — the caller already knows.
    expect(messagesOn(events, parentChatId)).toHaveLength(0);

    // A second stop is a no-op, not an error (mirrors patch_watch_stop).
    expect(await daemon.delegates.stop(parentChatId, id)).toBe(false);
  });

  it("stopping a subagent's own chat, as its Stop button does, settles it as stopped once and reports nothing", async () => {
    const { daemon, events, folder } = setupHanging();
    const parentChatId = await daemon.spawner.spawn({ folder });
    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'a slow task' }).run();
    await new Promise((r) => setTimeout(r, 20));

    await daemon.stopChat(id, 'user');
    await flushUntil(() => daemon.delegates.list(parentChatId)[0]?.status === 'stopped');

    expect(messagesOn(events, parentChatId)).toHaveLength(0);
    expect(await daemon.delegates.stop(parentChatId, id)).toBe(false);
  });

  it('stopping a subagent also ends the wake it armed, so it never resumes later', async () => {
    const { daemon, folder } = setupHanging();
    const parentChatId = await daemon.spawner.spawn({ folder });
    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'a slow task' }).run();
    await new Promise((r) => setTimeout(r, 20));
    const wake = (daemon as unknown as { wake: WakeScheduler }).wake;
    const now = Date.now();
    wake.schedule({ chatId: id, message: 'resume', fireAt: now + 3_600_000, createdAt: now });
    expect(wake.peek(id)).not.toBeNull();

    expect(await daemon.delegates.stop(parentChatId, id)).toBe(true);

    expect(wake.peek(id)).toBeNull();
  });

  it('lists a subagent nothing carries any more as failed even when its chat is not errored', async () => {
    const { daemon, folder } = setupHanging();
    const parentChatId = await daemon.spawner.spawn({ folder });
    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'a slow task' }).run();
    await new Promise((r) => setTimeout(r, 20));

    const d = daemon as unknown as {
      turnControl: { abandon(id: string): void };
      intake: { pumping: Set<string> };
      sessionTurns: {
        registry: {
          of(id: string): {
            session: {
              deps: {
                ledger: {
                  in(...s: string[]): { uuid: string }[];
                  advance(u: string, s: string): void;
                };
              };
            };
          }[];
        };
      };
      chatState: { setActivity(id: string, a: string): void };
    };
    d.turnControl.abandon(id);
    d.intake.pumping.delete(id);
    for (const { session } of d.sessionTurns.registry.of(id)) {
      const { ledger } = session.deps;
      for (const e of ledger.in('accepted', 'handed', 'started'))
        ledger.advance(e.uuid, 'cancelled');
    }
    d.chatState.setActivity(id, 'idle');
    expect(daemon.delegates.list(parentChatId)[0]).toMatchObject({ id, status: 'failed' });
  });

  it('lists a settled subagent that is not loaded, read from its meta', async () => {
    const { daemon, folder } = setupHanging();
    const parentChatId = await daemon.spawner.spawn({ folder });
    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'a slow task' }).run();
    await new Promise((r) => setTimeout(r, 20));
    await daemon.delegates.stop(parentChatId, id);

    (daemon as unknown as { chatState: { delete(id: string): boolean } }).chatState.delete(id);

    expect(daemon.delegates.listAll(parentChatId)).toEqual([
      expect.objectContaining({ id, status: 'stopped' }),
    ]);
  });

  it('a user pause interrupts the turn without settling or reporting it, and stop still works', async () => {
    const { daemon, events, folder } = setupHanging();
    const parentChatId = await daemon.spawner.spawn({ folder });
    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'a slow task' }).run();
    await new Promise((r) => setTimeout(r, 20));

    expect(await daemon.delegates.pause(parentChatId, id)).toBe(true);
    // Alive, not settled: still running, flagged paused, nothing delivered.
    expect(daemon.delegates.list(parentChatId)).toEqual([
      expect.objectContaining({ id, status: 'running', paused: true }),
    ]);
    expect(messagesOn(events, parentChatId)).toHaveLength(0);
    expect(shownRunning(events, parentChatId)).toEqual([
      expect.objectContaining({ id, status: 'paused', canStop: true }),
    ]);

    // Pausing again is idempotent; a stranger's id is refused.
    expect(await daemon.delegates.pause(parentChatId, id)).toBe(true);
    expect(await daemon.delegates.pause('someone-else', id)).toBe(false);

    // A paused agent can still be stopped outright.
    expect(await daemon.delegates.stop(parentChatId, id)).toBe(true);
    expect(daemon.delegates.list(parentChatId)[0]).toMatchObject({ id, status: 'stopped' });
    expect(await daemon.delegates.pause(parentChatId, id)).toBe(false);
  });

  it('a running child that stays silent for hours is never failed', async () => {
    let clock = 1_700_000_000_000;
    const { daemon, events, folder } = setupHanging({ now: () => clock });
    const parentChatId = await daemon.spawner.spawn({ folder });
    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'a slow task' }).run();
    clock += 6 * 60 * 60 * 1000;
    await new Promise((r) => setTimeout(r, 200));
    expect(daemon.delegates.list(parentChatId)[0]).toMatchObject({ id, status: 'running' });
    expect(messagesOn(events, parentChatId)).toHaveLength(0);
    await daemon.delegates.stop(parentChatId, id);
  });

  it('a child whose reply ends without a result is not reported failed to its parent', async () => {
    const stopped: SdkBackend = withSessions({
      async *run() {
        yield { type: 'assistant', content: 'partial' } as never;
      },
    });
    const { daemon, events, folder } = setup({ sdkBackend: withSessions(stopped) });
    const parentChatId = await daemon.spawner.spawn({ folder });
    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'work' }).run();
    await flushUntil(() => daemon.delegates.list(parentChatId)[0]?.status === 'done');
    expect(daemon.chatState.get(id)?.lastError ?? undefined).toBeUndefined();
    expect(messagesOn(events, parentChatId).some((m) => m.content.includes('FAILED'))).toBe(false);
  });

  it('indexes unsettled children, so the sweep and the start-up publish never walk every chat', async () => {
    const { daemon, folder } = setupHanging();
    const parentChatId = await daemon.spawner.spawn({ folder });
    await daemon.spawner.spawn({ folder });
    expect(daemon.delegates.liveParents()).toEqual([]);
    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'a slow task' }).run();
    expect(daemon.chatState.unsettledChildren().map((s) => s.chatId)).toEqual([id]);
    expect(daemon.delegates.liveParents()).toEqual([parentChatId]);
    await daemon.delegates.stop(parentChatId, id);
    expect(daemon.chatState.unsettledChildren()).toEqual([]);
    expect(daemon.delegates.liveParents()).toEqual([]);
  });

  it('resume only applies to a paused agent, and runs it again', async () => {
    const { daemon, folder } = setupHanging();
    const parentChatId = await daemon.spawner.spawn({ folder });
    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'a slow task' }).run();
    await new Promise((r) => setTimeout(r, 20));

    expect(await daemon.delegates.resume(parentChatId, id)).toBe(false);
    await daemon.delegates.pause(parentChatId, id);
    expect(await daemon.delegates.resume(parentChatId, id)).toBe(true);
    await flushUntil(() => daemon.delegates.list(parentChatId)[0]?.paused === undefined);
    expect(daemon.delegates.list(parentChatId)[0]?.status).toBe('running');
    await daemon.delegates.stop(parentChatId, id);
  });

  it('spinning off makes it an ordinary chat in the list and ends its reporting to the parent', async () => {
    const { daemon, events, folder } = setupHanging();
    const parentChatId = await daemon.spawner.spawn({ folder });
    const { id } = await daemon.delegates
      .prepare({
        parentChatId,
        prompt: 'a slow task',
        title: 'slow one',
      })
      .run();
    await new Promise((r) => setTimeout(r, 20));
    expect(daemon.listWithFilter({}).map((c) => c.chatId)).not.toContain(id);

    expect(daemon.delegates.spinOff('someone-else', id)).toBeUndefined();
    expect(daemon.delegates.spinOff(parentChatId, id)).toBe(id);

    expect(daemon.delegates.isDelegate(id)).toBe(false);
    expect(daemon.delegates.parentOf(id)).toBeUndefined();
    expect(daemon.listWithFilter({}).map((c) => c.chatId)).toContain(id);
    expect(daemon.delegates.list(parentChatId)).toEqual([]);
    expect(daemon.listWithFilter({}).find((c) => c.chatId === id)?.name).toBe('slow one');
    expect(
      events.some(
        (e) => e.type === 'chat.spawned' && e.chatId === id && e.parentChatId === parentChatId,
      ),
    ).toBe(true);
    expect(events.at(-1)).toBeDefined();
    expect(shownRunning(events, parentChatId)).toEqual([]);
    // Spun off, it is no longer stopped with its parent.
    await daemon.stopChat(id, 'user');
  });

  it("counts a running subagent in the parent's chat.state backgroundTasks, and drops it once stopped", async () => {
    const { daemon, events, folder } = setupHanging();
    const parentChatId = await daemon.spawner.spawn({ folder });
    const lastCount = () =>
      events
        .filter(
          (e): e is Extract<WireEvent, { type: 'chat.state' }> =>
            e.type === 'chat.state' && e.chatId === parentChatId,
        )
        .at(-1)?.backgroundTasks;

    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'a slow task' }).run();
    await flushUntil(() => lastCount() === 1);

    await daemon.delegates.stop(parentChatId, id);
    await flushUntil(() => lastCount() === 0);
  });

  it('reports the sub-agent share of the count as runningAgents', async () => {
    const { daemon, events, folder } = setupHanging();
    const parentChatId = await daemon.spawner.spawn({ folder });
    const last = () =>
      events
        .filter(
          (e): e is Extract<WireEvent, { type: 'chat.state' }> =>
            e.type === 'chat.state' && e.chatId === parentChatId,
        )
        .at(-1);

    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'a slow task' }).run();
    await flushUntil(() => last()?.runningAgents === 1);
    expect(last()?.backgroundTasks).toBe(1);

    await daemon.delegates.stop(parentChatId, id);
    await flushUntil(() => last()?.runningAgents === 0);
  });

  it('builds a chat.state and lists delegates without scanning every chat on disk (reconnect does both per chat)', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-delegate-scan-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-delegate-scan-folder-')));
    const store = createMetaStore(home);
    let listCalls = 0;
    const metaStore = {
      ...store,
      list: () => {
        listCalls++;
        return store.list();
      },
    };
    let n = 0;
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore,
      sdkBackend: hangingBackend(),
      ...withAvailability(fakeAccountService()),
      emit: () => {},
      logger: silent,
      now: () => 1_700_000_000_000,
      generateChatId: () => `scan-${++n}`,
      discoverMcpServers: () => [],
    });
    const parentChatId = await daemon.spawner.spawn({ folder });
    await daemon.delegates.prepare({ parentChatId, prompt: 'a slow task' }).run();

    listCalls = 0;
    expect(daemon.stateEvent.build(parentChatId)?.backgroundTasks).toBe(1);
    expect(daemon.stateEvent.build(parentChatId)?.runningAgents).toBe(1);
    expect(listCalls).toBe(0);
    // A chat's replay lists its delegates, and a reconnect replays every chat.
    expect(daemon.delegates.list(parentChatId)).toHaveLength(1);
    expect(listCalls).toBe(0);
  });

  it('stopping a parent ends its turn and leaves its subagents running', async () => {
    const { daemon, events, folder } = setupHanging();
    const parentChatId = await daemon.spawner.spawn({ folder });
    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'a slow task' }).run();
    await daemon.stopChat(parentChatId, 'user');
    expect(shownRunning(events, parentChatId)).toEqual([
      expect.objectContaining({ kind: 'agent', id, status: 'running' }),
    ]);
    await daemon.delegates.stop(parentChatId, id);
  });

  it('announces a new subagent as running the moment it is created', async () => {
    const { daemon, events, folder } = setupHanging();
    const parentChatId = await daemon.spawner.spawn({ folder });
    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'a slow task' }).run();
    expect(shownRunning(events, parentChatId)).toEqual([
      expect.objectContaining({ kind: 'agent', id, status: 'running', canStop: true }),
    ]);
  });

  it("a chat cannot stop another chat's delegate", async () => {
    const { daemon, folder } = setupHanging();
    const parentChatId = await daemon.spawner.spawn({ folder });
    const strangerChatId = await daemon.spawner.spawn({ folder });
    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'task' }).run();
    await new Promise((r) => setTimeout(r, 20));

    expect(await daemon.delegates.stop(strangerChatId, id)).toBe(false);
    expect(daemon.delegates.list(parentChatId)[0]?.status).toBe('running');

    await daemon.delegates.stop(parentChatId, id); // clean up the hung turn
  });

  it('archiving the parent stops its still-running subagents', async () => {
    const { daemon, folder } = setupHanging();
    const parentChatId = await daemon.spawner.spawn({ folder });
    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'task' }).run();
    await vi.waitFor(() => expect(daemon.sessionTurns.isWorking(id)).toBe(true));

    await daemon.lifecycle.setArchived(parentChatId, true);

    expect(daemon.delegates.list(parentChatId)).toEqual([
      expect.objectContaining({ id, status: 'stopped' }),
    ]);
  });

  it('a finished delegate is unaffected by a later archive/stop of its parent', async () => {
    const { daemon, sdk, events, folder } = setup();
    const parentChatId = await daemon.spawner.spawn({ folder });
    sdk.enqueue([{ type: 'assistant', content: 'done already' }, { type: 'result' }]);
    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'quick task' }).run();
    await flushUntil(() =>
      messagesOn(events, parentChatId).some((m) => m.content.includes('done already')),
    );

    await daemon.lifecycle.setArchived(parentChatId, true);
    expect(daemon.delegates.list(parentChatId)).toEqual([
      expect.objectContaining({ id, status: 'done' }),
    ]);
  });

  it("disables the user-facing tools for a subagent's turn, on top of the user's own toggles", async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-delegate-tools-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-delegate-tools-folder-')));
    mkdirSync(folder, { recursive: true });
    const disabledByChatId = new Map<string, string[] | undefined>();
    const capturingBackend: SdkBackend = withSessions({
      async *run(opts) {
        disabledByChatId.set(opts.chatId ?? '', opts.disabledTools);
        yield { type: 'assistant', content: 'ok' };
        yield { type: 'result' };
      },
    });
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions(capturingBackend),
      ...withAvailability(fakeAccountService()),
      emit: () => undefined,
      logger: silent,
      now: () => 1_700_000_000_000,
      generateChatId: (() => {
        let n = 0;
        return () => `tools-${++n}`;
      })(),
      discoverMcpServers: () => [],
    });
    const parentChatId = await daemon.spawner.spawn({ folder });
    const { id } = await daemon.delegates.prepare({ parentChatId, prompt: 'task' }).run();
    await new Promise((r) => setTimeout(r, 20));

    expect(disabledByChatId.get(id)).toEqual(
      expect.arrayContaining([
        'mcp__patch__patch_notify',
        'mcp__patch__patch_report',
        'mcp__patch__patch_call',
        'mcp__patch__patch_speak',
        'mcp__patch__patch_ask_human',
        'mcp__patch__patch_artifact',
        'mcp__patch__patch_send_back',
        'mcp__patch__patch_send_to',
      ]),
    );
    // It may ask to start a chat or an agent of its own: the card is shown on its parent.
    expect(disabledByChatId.get(id)).not.toContain('mcp__patch__patch_agent');
    expect(disabledByChatId.get(id)).not.toContain('mcp__patch__patch_spawn');
  });

  it("denies a subagent's permission request at once instead of raising it to the user", async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-delegate-ask-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-delegate-ask-folder-')));
    mkdirSync(folder, { recursive: true });
    const events: WireEvent[] = [];
    let denyMessage: string | undefined;
    let asked = false;
    const askingBackend: SdkBackend = withSessions({
      async *run(opts) {
        // Only the child asks; the parent's turn that receives its result must not.
        if (asked) {
          yield { type: 'result' };
          return;
        }
        asked = true;
        const decision = await opts.onPermissionRequest!({
          tool: 'AskUserQuestion',
          args: { question: 'Which approach?' },
          description: 'Which approach should I take?',
          callId: 'call-1',
        });
        denyMessage = decision.denyMessage;
        yield { type: 'assistant', content: decision.approve ? 'took approach A' : 'gave up' };
        yield { type: 'result' };
      },
    });
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions(askingBackend),
      ...withAvailability(fakeAccountService()),
      emit: (e) => events.push(e),
      logger: silent,
      now: () => 1_700_000_000_000,
      generateChatId: (() => {
        let n = 0;
        return () => `ask-${++n}`;
      })(),
      discoverMcpServers: () => [],
    });
    const parentChatId = await daemon.spawner.spawn({
      folder,
      permissionMode: 'bypassPermissions',
    });
    const { id } = await daemon.delegates
      .prepare({ parentChatId, prompt: 'pick an approach' })
      .run();
    expect(daemon.permissionMode.of(id)).toBe('bypassPermissions');

    await flushUntil(() => daemon.delegates.list(parentChatId)[0]?.status === 'done');
    expect(denyMessage).toBe(SUBAGENT_PERMISSION_DENIED_MESSAGE);
    expect(events.some((e) => e.type === 'chat.permission_request')).toBe(false);
    expect(daemon.chatState.get(parentChatId)?.activity).not.toBe('awaiting-permission');
    expect(daemon.delegates.list(parentChatId)[0]).toMatchObject({ id, status: 'done' });
  });

  describe('Task/Agent semantics — wait, capabilities, stay alive', () => {
    it('wait: true hands the final reply back inline and does NOT also deliver it as a [from] turn', async () => {
      const { daemon, sdk, events, folder } = setup();
      const parentChatId = await daemon.spawner.spawn({ folder });
      sdk.enqueue([{ type: 'assistant', content: 'the inline answer' }, { type: 'result' }]);
      const res = await daemon.delegates
        .prepare({ parentChatId, prompt: 'do it', wait: true })
        .run();
      expect(res.result).toBeDefined();
      const settled = await res.result!;
      expect(settled).toEqual({ status: 'done', reply: 'the inline answer' });
      await new Promise((r) => setTimeout(r, 50));
      expect(
        messagesOn(events, parentChatId).some(
          (m) => m.role === 'user' && m.content.includes('[from '),
        ),
      ).toBe(false);
    });

    it('wait: true reports a failure inline too', async () => {
      const home = mkdtempSync(join(tmpdir(), 'patch-delegate-waitfail-'));
      const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-delegate-waitfail-f-')));
      const failing: SdkBackend = withSessions({
        async *run(): AsyncIterable<never> {
          throw new Error('session not found');
        },
      });
      let n = 0;
      const daemon = new Daemon({
        hostId: 'd1',
        metaStore: createMetaStore(home),
        sdkBackend: withSessions(failing),
        ...withAvailability(fakeAccountService()),
        emit: () => undefined,
        logger: silent,
        now: () => 1_700_000_000_000,
        generateChatId: () => `wf-${++n}`,
        discoverMcpServers: () => [],
      });
      const parentChatId = await daemon.spawner.spawn({ folder });
      const res = await daemon.delegates.prepare({ parentChatId, prompt: 'x', wait: true }).run();
      const settled = await res.result!;
      expect(settled.status).toBe('failed');
      expect(settled.reply).toContain('FAILED');
    });

    it("disallowedTools are the subagent's capability limits, on top of the always-disabled set", async () => {
      const home = mkdtempSync(join(tmpdir(), 'patch-delegate-caps-'));
      const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-delegate-caps-folder-')));
      const seen = new Map<string, string[] | undefined>();
      const backend: SdkBackend = withSessions({
        async *run(opts) {
          seen.set(opts.chatId ?? '', opts.disabledTools);
          yield { type: 'assistant', content: 'ok' };
          yield { type: 'result' };
        },
      });
      let n = 0;
      const daemon = new Daemon({
        hostId: 'd1',
        metaStore: createMetaStore(home),
        sdkBackend: withSessions(backend),
        ...withAvailability(fakeAccountService()),
        emit: () => undefined,
        logger: silent,
        now: () => 1_700_000_000_000,
        generateChatId: () => `caps-${++n}`,
        discoverMcpServers: () => [],
      });
      const parentChatId = await daemon.spawner.spawn({ folder });
      const { id } = await daemon.delegates
        .prepare({
          parentChatId,
          prompt: 'task',
          disallowedTools: ['Bash', 'Write'],
        })
        .run();
      await flushUntil(() => seen.has(id));
      expect(seen.get(id)).toEqual(
        expect.arrayContaining(['Bash', 'Write', 'mcp__patch__patch_notify']),
      );
    });

    it('sendToDelegate re-arms a finished subagent, keeps its context, and returns the next reply', async () => {
      const { daemon, sdk, folder } = setup();
      const parentChatId = await daemon.spawner.spawn({ folder });
      sdk.enqueue([{ type: 'assistant', content: 'first' }, { type: 'result' }]);
      const first = await daemon.delegates
        .prepare({ parentChatId, prompt: 'start', wait: true })
        .run();
      expect((await first.result!).reply).toBe('first');
      expect(daemon.delegates.list(parentChatId)[0]!.status).toBe('done');

      sdk.enqueue([{ type: 'assistant', content: 'second' }, { type: 'result' }]);
      const next = await daemon.delegates.send({
        parentChatId,
        id: first.id,
        message: 'and now this',
        wait: true,
      });
      expect(await next.result!).toEqual({ status: 'done', reply: 'second' });
      expect(daemon.delegates.list(parentChatId)).toHaveLength(1);
    });

    it('a follow-up wake restarts the run clock host-side and a reconnecting surface is told the same start', async () => {
      const { daemon, sdk, folder } = setup();
      const parentChatId = await daemon.spawner.spawn({ folder });
      sdk.enqueue([{ type: 'assistant', content: 'first' }, { type: 'result' }]);
      const first = await daemon.delegates
        .prepare({ parentChatId, prompt: 'start', wait: true })
        .run();
      await first.result!;

      sdk.enqueue([{ type: 'assistant', content: 'second' }, { type: 'result' }]);
      const next = await daemon.delegates.send({
        parentChatId,
        id: first.id,
        message: 'again',
        wait: true,
      });
      await next.result!;
      const meta = (
        daemon as unknown as { opts: { metaStore: { read(id: string): any } } }
      ).opts.metaStore.read(first.id);
      expect(meta.subagent.followUp).toBe(true);
      expect(meta.subagent.runStartedAt).toBe(1_700_000_000_000);
    });

    it("sendToDelegate refuses another chat's subagent and a non-subagent", async () => {
      const { daemon, folder } = setup();
      const a = await daemon.spawner.spawn({ folder });
      const b = await daemon.spawner.spawn({ folder });
      const { id } = await daemon.delegates.prepare({ parentChatId: a, prompt: 'x' }).run();
      await expect(daemon.delegates.send({ parentChatId: b, id, message: 'hi' })).rejects.toThrow(
        /not a subagent/,
      );
      await expect(
        daemon.delegates.send({ parentChatId: a, id: b, message: 'hi' }),
      ).rejects.toThrow(/not a subagent/);
    });
  });
});

describe('patch_delegate across a host restart', () => {
  function setupWaitGone() {
    const home = mkdtempSync(join(tmpdir(), 'patch-delegate-gone-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-delegate-gone-f-')));
    const events: WireEvent[] = [];
    const sdk = createMockSdkBackend();
    sdk.enqueue([{ type: 'assistant', content: 'done it' }, { type: 'result' }]);
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions(sdk),
      ...withAvailability(fakeAccountService()),
      emit: (e) => events.push(e),
      logger: silent,
      now: () => 1_700_000_000_000,
      generateChatId: (() => {
        let n = 0;
        return () => `gone-${++n}`;
      })(),
      discoverMcpServers: () => [],
    });
    return { daemon, events, folder };
  }

  function host(home: string, sdkBackend: SdkBackend) {
    const events: WireEvent[] = [];
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend,
      ...withAvailability(fakeAccountService()),
      emit: (e) => events.push(e),
      logger: silent,
      now: () => 1_700_000_000_000,
      generateChatId: (() => {
        let n = 0;
        return () => `r${++n}-${Math.random().toString(36).slice(2, 6)}`;
      })(),
      discoverMcpServers: () => [],
    });
    return { daemon, events };
  }
  const held: SdkBackend = withSessions({
    async *run() {
      await new Promise<void>(() => undefined);
    },
  } as unknown as SdkBackend);

  it('a background subagent cut off by a restart is continued, and the parent is told its result', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-delegate-restart-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-delegate-restart-f-')));
    let parentChatId = '';
    let childId = '';
    {
      const { daemon } = host(home, held);
      parentChatId = await daemon.spawner.spawn({ folder });
      ({ id: childId } = await daemon.delegates
        .prepare({
          parentChatId,
          prompt: 'work',
          title: 'Worker',
        })
        .run());
      await new Promise((r) => setTimeout(r, 30));
      daemon.shutdown();
    }
    const sdk = createMockSdkBackend();
    sdk.enqueue([{ type: 'assistant', content: 'all done' }, { type: 'result' }]);
    const { daemon, events } = host(home, sdk);
    daemon.startup.hydrate();
    // The cut-off subagent carries on after the restart and reports its result up.
    await flushUntil(() =>
      messagesOn(events, parentChatId).some((m) => m.content.includes(`agent ${childId}`)),
    );
    expect(
      messagesOn(events, parentChatId)
        .map((m) => m.content)
        .join('\n'),
    ).toContain('all done');
    daemon.shutdown();
  });

  it('a settled subagent whose own child is cut off by a restart is woken by the result, and reports up', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-delegate-restart2-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-delegate-restart2-f-')));
    let topId = '';
    let midId = '';
    let leafId = '';
    {
      const sdk1 = createMockSdkBackend();
      sdk1.enqueue([{ type: 'assistant', content: 'waiting on leaf' }, { type: 'result' }]);
      let n = 0;
      const { daemon } = host(home, sdk1);
      topId = await daemon.spawner.spawn({ folder });
      ({ id: midId } = await daemon.delegates
        .prepare({
          parentChatId: topId,
          prompt: 'mid',
          title: 'Mid',
        })
        .run());
      await new Promise((r) => setTimeout(r, 50));
      // the middle agent has settled; now its own child starts and hangs
      (daemon as unknown as { opts: { sdkBackend: SdkBackend } }).opts.sdkBackend =
        withSessions(held);
      ({ id: leafId } = await daemon.delegates
        .prepare({
          parentChatId: midId,
          prompt: 'leaf',
          title: 'Leaf',
        })
        .run());
      void n;
      await new Promise((r) => setTimeout(r, 30));
      daemon.shutdown();
    }
    const sdk = createMockSdkBackend();
    sdk.enqueue([{ type: 'assistant', content: 'leaf finished' }, { type: 'result' }]);
    sdk.enqueue([{ type: 'assistant', content: 'mid relays leaf finished' }, { type: 'result' }]);
    const { daemon, events } = host(home, sdk);
    daemon.startup.hydrate();
    await daemon.continueChat(leafId);
    await flushUntil(() =>
      messagesOn(events, topId).some((m) => m.content.includes('mid relays leaf finished')),
    );
    expect(leafId).not.toBe('');
    daemon.shutdown();
  });

  it('a waiting caller that went away gets the result delivered to the parent as a turn instead', async () => {
    const { daemon, events, folder } = setupWaitGone();
    const parentChatId = await daemon.spawner.spawn({ folder });
    const { id, result } = await daemon.delegates
      .prepare({
        parentChatId,
        prompt: 'work',
        title: 'Worker',
        wait: true,
      })
      .run();
    void result;
    daemon.delegates.abandonWait(id);
    await flushUntil(() =>
      messagesOn(events, parentChatId).some((m) => m.content.includes(`agent ${id}`)),
    );
    expect(
      messagesOn(events, parentChatId)
        .map((m) => m.content)
        .join('\n'),
    ).toContain('done it');
  });
});
