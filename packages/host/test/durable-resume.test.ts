// A host restart finds a turn still running under its runner: it reattaches to
// that turn instead of re-sending it as "cut off" (spec/02 § Turns outlive the
// host). A turn with no runner left is cut off as before.

import { describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore, type MetaStore } from '../src/meta.js';
import type { DurableTurnConfig } from '../src/durableTurn.js';
import type { SdkBackend, SdkRunOptions } from '../src/sdkBackend.js';
import { fakeAccountService } from '../src/testingAccountService.js';

const silent = pino({ level: 'silent' });
const tick = (ms = 15): Promise<void> => new Promise((r) => setTimeout(r, ms));

function host(
  home: string,
  backend: SdkBackend,
  durableTurns: DurableTurnConfig,
  events: unknown[] = [],
  logger: pino.Logger = silent,
  store?: MetaStore,
) {
  let id = 0;
  const metaStore = store ?? createMetaStore(home);
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: backend,
    accountService: fakeAccountService(),
    durableTurns,
    emit: (e) => void events.push(e),
    logger,
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
  });
  return { daemon, metaStore };
}

/** What the previous host left in the turn directory. */
function leaveTurn(
  cfg: DurableTurnConfig,
  chatId: string,
  localId: string | undefined,
  state: 'live' | 'exited' | 'lost',
  consumed?: { offset: number; envelopes: number },
): string {
  const dir = join(cfg.turnsDir, chatId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'turn.json'),
    JSON.stringify({ chatId, ...(localId !== undefined ? { localId } : {}) }),
  );
  if (consumed) writeFileSync(join(dir, 'consumed.json'), JSON.stringify(consumed));
  if (state === 'exited') writeFileSync(join(dir, 'exit.json'), '{"code":0,"signal":null}');
  if (state === 'live') {
    writeFileSync(join(dir, 'runner.json'), JSON.stringify({ pid: process.pid, claudePid: null }));
    writeFileSync(join(dir, 's'), '');
  }
  return dir;
}

async function interruptedChat(
  state: 'live' | 'exited' | 'lost',
  beforeSecondHost?: (cfg: DurableTurnConfig, chatId: string) => void,
  logger: pino.Logger = silent,
  /** Hold start-up work for `host.reconciled`, as a real host does. */
  inWindow?: (daemon: Daemon, chatId: string, seen: SdkRunOptions[]) => Promise<void>,
) {
  const home = mkdtempSync(join(tmpdir(), 'patch-dres-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-dresf-')));
  const cfg: DurableTurnConfig = {
    turnsDir: join(home, 'turns'),
    runner: { command: 'unused', args: [] },
  };
  // The first host: a turn that never finishes.
  const gates: Array<() => void> = [];
  const firstBackend: SdkBackend = {
    async *run() {
      await new Promise<void>((r) => gates.push(r));
      yield { type: 'result', sessionId: 'sess' };
    },
  };
  const first = host(home, firstBackend, cfg);
  const chatId = await first.daemon.spawner.spawn({ folder });
  void first.daemon.pump.sendInput({ chatId, message: 'first', localId: 'L0' });
  await vi.waitFor(() => expect(gates).toHaveLength(1), { timeout: 10_000 });
  gates.shift()?.();
  await vi.waitFor(() => expect(first.metaStore.read(chatId)?.pendingTurn).toBeUndefined(), {
    timeout: 10_000,
  });
  void first.daemon.pump.sendInput({ chatId, message: 'running', localId: 'L1' });
  await vi.waitFor(() => expect(gates).toHaveLength(1), { timeout: 10_000 });
  const dir = leaveTurn(cfg, chatId, 'L1', state, { offset: 42, envelopes: 2 });

  const seen: SdkRunOptions[] = [];
  const secondBackend: SdkBackend = {
    async *run(opts) {
      seen.push(opts);
      yield { type: 'result', sessionId: 'sess2' };
    },
  };
  const secondEvents: unknown[] = [];
  beforeSecondHost?.(cfg, chatId);
  const second = host(home, secondBackend, cfg, secondEvents, logger);
  if (inWindow) {
    second.daemon.startup.hydrate({ deferWorkUntilReconciled: true });
    await inWindow(second.daemon, chatId, seen);
    second.daemon.startup.resumeAfterReconciliation();
  } else {
    second.daemon.startup.hydrate();
  }
  await tick(300);
  return { seen, dir, chatId, cfg, secondEvents };
}

/**
 * A chat whose turn L1 finished in the log, with the runner directory (and, if `owed`,
 * the owed record) the previous host left behind; then a second host starts over it.
 */
async function finishedTurnLeftover(
  state: 'live' | 'exited',
  owed: boolean,
  runner?: { pid: number; claudePid: number },
) {
  const home = mkdtempSync(join(tmpdir(), 'patch-dres-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-dresf-')));
  const cfg: DurableTurnConfig = {
    turnsDir: join(home, 'turns'),
    runner: { command: 'unused', args: [] },
  };
  const done: SdkBackend = {
    async *run() {
      yield { type: 'result', sessionId: 'sess' };
    },
  };
  const first = host(home, done, cfg);
  const chatId = await first.daemon.spawner.spawn({ folder });
  void first.daemon.pump.sendInput({ chatId, message: 'finished', localId: 'L1' });
  await tick(60);
  const dir = leaveTurn(cfg, chatId, 'L1', state, { offset: 42, envelopes: 2 });
  if (runner) {
    writeFileSync(join(dir, 'runner.json'), JSON.stringify(runner));
  }
  if (owed) {
    first.metaStore.update(chatId, (m) => ({
      ...m,
      pendingTurn: { message: 'finished', localId: 'L1' },
    }));
  }
  const seen: SdkRunOptions[] = [];
  const second = host(
    home,
    {
      async *run(opts) {
        seen.push(opts);
        yield { type: 'result', sessionId: 'sess2' };
      },
    },
    cfg,
  );
  second.daemon.startup.hydrate();
  await tick(60);
  return { seen, dir, chatId, second };
}

describe('resuming a turn that outlived the host', () => {
  // The host died after recording a turn's end and before dropping the owed record or the
  // runner's directory. The log's end is the one authority: the turn is finished, so it is
  // neither reattached nor re-run, and both leftovers go.
  // The same fault, aimed at the instant between the end write and the owed record's
  // clearing, with the runner's directory still on disk: x20, none re-run or Continued.
  it.each(Array.from({ length: 20 }, (_, n) => n))(
    'killed between the turn end and clearing the owed record, runner directory left: finished (run %i)',
    async () => {
      const home = mkdtempSync(join(tmpdir(), 'patch-dres-'));
      const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-dresf-')));
      const cfg: DurableTurnConfig = {
        turnsDir: join(home, 'turns'),
        runner: { command: 'unused', args: [] },
      };
      const real = createMetaStore(home);
      let dead = false;
      const dying: MetaStore = {
        ...real,
        write: (m) => (dead ? undefined : real.write(m)),
        update: (id, mut) => {
          const cur = real.read(id);
          if (dead && cur) return cur;
          if (cur?.pendingTurn?.localId === 'L1' && mut(cur).pendingTurn === undefined) {
            dead = true;
            return cur;
          }
          return real.update(id, mut);
        },
      };
      const done: SdkBackend = {
        async *run() {
          yield { type: 'result', sessionId: 'sess' };
        },
      };
      const first = host(home, done, cfg, [], silent, dying);
      const chatId = await first.daemon.spawner.spawn({ folder });
      void first.daemon.pump.sendInput({ chatId, message: 'finished', localId: 'L1' });
      await tick(60);
      expect(dead).toBe(true);
      expect(real.read(chatId)?.pendingTurn?.localId).toBe('L1');
      const dir = leaveTurn(cfg, chatId, 'L1', 'exited', { offset: 42, envelopes: 2 });

      const seen: SdkRunOptions[] = [];
      const second = host(
        home,
        {
          async *run(opts) {
            seen.push(opts);
            yield { type: 'result', sessionId: 'sess2' };
          },
        },
        cfg,
      );
      second.daemon.startup.hydrate();
      await tick(60);

      expect(seen).toHaveLength(0);
      expect(existsSync(dir)).toBe(false);
      expect(second.metaStore.read(chatId)?.pendingTurn).toBeUndefined();
      expect(second.metaStore.read(chatId)?.lastError).toBeUndefined();
    },
  );

  it.each([
    ['exited', true],
    ['exited', false],
  ] as const)(
    'a %s runner directory (owed record still there: %s) for a turn the log shows finished is dropped',
    async (state, owed) => {
      const { seen, dir, chatId, second } = await finishedTurnLeftover(state, owed);
      expect(seen).toHaveLength(0);
      expect(existsSync(dir)).toBe(false);
      expect(second.metaStore.read(chatId)?.pendingTurn).toBeUndefined();
    },
  );

  // A runner still alive for a finished turn is stopped with its claude, not just
  // forgotten: real processes stand in for the runner and its claude.
  it('a live runner for a turn the log shows finished is stopped, and its directory removed', async () => {
    const stand = (): ChildProcess =>
      spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        detached: true,
        stdio: 'ignore',
      });
    const runner = stand();
    const claude = stand();
    try {
      const { seen, dir } = await finishedTurnLeftover('live', true, {
        pid: runner.pid!,
        claudePid: claude.pid!,
      });
      expect(seen).toHaveLength(0);
      expect(existsSync(dir)).toBe(false);
      for (const child of [runner, claude]) {
        for (let i = 0; i < 100 && child.exitCode === null && child.signalCode === null; i++) {
          await tick(20);
        }
        expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
      }
    } finally {
      runner.kill('SIGKILL');
      claude.kill('SIGKILL');
    }
  });

  it.each(['live', 'exited'] as const)(
    'reattaches to a %s turn and re-sends the prompt verbatim',
    async (state) => {
      const { seen, chatId, cfg } = await interruptedChat(state);
      expect(seen).toHaveLength(1);
      expect(seen[0]?.prompt).toBe('running');
      expect(seen[0]?.durableTurn).toMatchObject({
        chatId,
        localId: 'L1',
        attach: { consumed: { offset: 42, envelopes: 2 } },
      });
      expect(seen[0]?.durableTurn?.config).toBe(cfg);
    },
  );

  // A job-fired chat's first turn is its spawn prompt. It is given its id when
  // it is accepted, the same on the owed-turn record and in the turn directory,
  // so a restart matches it like any other turn.
  it('reattaches to a spawn-prompt turn by the id it was accepted under', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-dres-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-dresf-')));
    const cfg: DurableTurnConfig = {
      turnsDir: join(home, 'turns'),
      runner: { command: 'unused', args: [] },
    };
    const firstBackend: SdkBackend = {
      async *run() {
        await new Promise<void>(() => undefined);
      },
    };
    const first = host(home, firstBackend, cfg);
    const chatId = await first.daemon.spawner.spawn({ folder, prompt: 'job prompt' });
    await tick();
    const owedId = first.metaStore.read(chatId)?.pendingTurn?.localId;
    expect(owedId).toBeDefined();
    leaveTurn(cfg, chatId, owedId, 'live', { offset: 7, envelopes: -1 });

    const seen: SdkRunOptions[] = [];
    const second = host(
      home,
      {
        async *run(opts) {
          seen.push(opts);
          yield { type: 'result', sessionId: 's2' };
        },
      },
      cfg,
    );
    second.daemon.startup.hydrate();
    await tick(60);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.prompt).toBe('job prompt');
    expect(seen[0]?.durableTurn?.localId).toBe(owedId);
    expect(seen[0]?.durableTurn?.attach).toEqual({
      consumed: { offset: 7, envelopes: -1 },
      resendsPrompt: true,
    });
  });

  it.each(['live', 'exited'] as const)(
    'adds no user message to the chat when it reattaches to a %s turn',
    async (state) => {
      const { secondEvents } = await interruptedChat(state);
      const userMessages = (secondEvents as Array<{ type: string; role?: string }>).filter(
        (e) => e.type === 'chat.message' && e.role === 'user',
      );
      expect(userMessages).toEqual([]);
    },
  );

  // 2026-11-12: an overdue wake loaded before the resend started its own turn
  // first, took the reattach marker and killed the surviving runner.
  it('reattaches the live turn first and fires an overdue wake after it, not before', async () => {
    const { seen, chatId, cfg } = await interruptedChat('live', (_cfg, id) => {
      const home = join(_cfg.turnsDir, '..');
      writeFileSync(
        join(home, 'chats', id, 'wake.json'),
        JSON.stringify({
          chatId: id,
          message: 'check in',
          fireAt: 1_700_000_000_000 - 13 * 60_000,
          createdAt: 0,
        }),
      );
    });
    // The overdue wake is the second turn: wait for it rather than guess how long it takes.
    await vi.waitFor(() => expect(seen).toHaveLength(2), { timeout: 10_000 });
    expect(seen[0]?.prompt).toBe('running');
    expect(seen[0]?.durableTurn).toMatchObject({
      chatId,
      localId: 'L1',
      attach: { consumed: { offset: 42, envelopes: 2 } },
    });
    expect(seen[0]?.durableTurn?.config).toBe(cfg);
    expect(seen[1]?.prompt).toContain('check in');
  });

  // 2026-11-23, a self-update: a message the server held across the restart
  // arrived after auth but before `host.reconciled`. It started a turn at
  // once, which retired the surviving runner on disk and SIGTERMed its claude.
  it('queues a message that arrives before start-up reattaches the live turn, then runs it after', async () => {
    let seenInWindow = -1;
    const { seen, chatId } = await interruptedChat('live', undefined, silent, async (d, id, s) => {
      await d.pump.sendInput({ chatId: id, message: 'sent during the restart', localId: 'L2' });
      await tick();
      seenInWindow = s.length;
    });
    // Nothing started while the host had not yet reattached.
    expect(seenInWindow).toBe(0);
    // The surviving turn is reattached, not replaced, and the message runs after it.
    expect(seen[0]?.prompt).toBe('running');
    expect(seen[0]?.durableTurn).toMatchObject({
      chatId,
      localId: 'L1',
      attach: { consumed: { offset: 42, envelopes: 2 } },
    });
    await vi.waitFor(() => expect(seen).toHaveLength(2));
    expect(seen[1]?.prompt).toContain('sent during the restart');
    expect(seen[1]?.durableTurn?.attach).toBeUndefined();
  });

  it('cuts a turn off when its runner is gone, and clears the directory', async () => {
    const { seen, dir } = await interruptedChat('lost');
    // Not re-sent under a hidden reminder: the chat is Interrupted and waits for
    // Continue (spec/12 § Continue).
    expect(seen).toHaveLength(0);
    expect(existsSync(dir)).toBe(false);
  });

  it('ends a turn directory that belongs to no owed turn', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-dres-'));
    const cfg: DurableTurnConfig = {
      turnsDir: join(home, 'turns'),
      runner: { command: 'unused', args: [] },
    };
    const dir = leaveTurn(cfg, 'ghost-chat', 'L9', 'exited');
    const backend: SdkBackend = { async *run() {} };
    host(home, backend, cfg).daemon.startup.hydrate();
    await tick(30);
    expect(existsSync(dir)).toBe(false);
  });

  it('does not start a turn under a runner when none is configured', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-dres-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-dresf-')));
    const seen: SdkRunOptions[] = [];
    const backend: SdkBackend = {
      async *run(opts) {
        seen.push(opts);
        yield { type: 'result', sessionId: 's' };
      },
    };
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: backend,
      accountService: fakeAccountService(),
      emit: () => undefined,
      logger: silent,
      now: () => 1,
      generateChatId: () => 'c',
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'hi', localId: 'L' });
    await tick(30);
    expect(seen[0]?.durableTurn).toBeUndefined();
  });
});

describe('a corrupt durable turn file', () => {
  const capture = () => {
    const lines: Array<Record<string, unknown>> = [];
    const logger = pino(
      { level: 'error' },
      { write: (l: string) => void lines.push(JSON.parse(l) as Record<string, unknown>) },
    );
    return { lines, logger };
  };

  it('does not stop the healthy resume or the retiring of the other leftovers', async () => {
    const { lines, logger } = capture();
    const dead = { pid: 2 ** 22 + 12345, claudePid: null };
    let bad = '';
    let good = '';
    const { seen } = await interruptedChat(
      'live',
      (cfg) => {
        // Sorts before and after: the bad one must not stop the later one.
        bad = leaveTurn(cfg, 'a-orphan', 'X', 'lost');
        writeFileSync(join(bad, 'runner.json'), '{"pid": 12');
        good = leaveTurn(cfg, 'z-orphan', 'Y', 'lost');
        writeFileSync(join(good, 'runner.json'), JSON.stringify(dead));
      },
      logger,
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]?.durableTurn?.attach).toBeDefined();
    expect(existsSync(good)).toBe(false);
    expect(lines.some((l) => l.chatId === 'a-orphan' && String(l.dir).includes('a-orphan'))).toBe(
      true,
    );
  });

  it("treats that chat's turn as cut off, logging chatId and path", async () => {
    const { lines, logger } = capture();
    // 'lost': retiring a 'live' fixture would SIGTERM this test process.
    const { seen, chatId } = await interruptedChat(
      'lost',
      (cfg, id) => writeFileSync(join(cfg.turnsDir, id, 'turn.json'), '{trunc'),
      logger,
    );
    expect(seen).toHaveLength(0);
    expect(lines.some((l) => l.chatId === chatId && String(l.dir).includes(chatId))).toBe(true);
  });
});

// spec/05 § Loading: nothing arrives twice. The handled point is written when
// the next message is taken, so a host killed after it logged a message but
// before that point moves on has the same message replayed to its successor.
describe('a reattached Codex turn', () => {
  it('logs a message the previous host already logged once, not twice', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-dres-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-dresf-')));
    const cfg: DurableTurnConfig = {
      turnsDir: join(home, 'turns'),
      runner: { command: 'unused', args: [] },
    };
    const said = (events: unknown[]): string[] =>
      (events as Array<{ type: string; role?: string; content?: string }>)
        .filter((e) => e.type === 'chat.message' && e.role === 'assistant')
        .map((e) => e.content ?? '');
    const firstEvents: unknown[] = [];
    const firstBackend: SdkBackend = {
      async *run() {
        yield { type: 'system', sessionId: 'codex-th1' };
        yield { type: 'assistant', content: 'first', nativeId: 'item-1' };
        await new Promise<void>(() => undefined); // the host is killed here
      },
    };
    const first = host(home, firstBackend, cfg, firstEvents);
    const chatId = await first.daemon.spawner.spawn({ folder, model: 'openai/gpt-5' });
    void first.daemon.pump.sendInput({ chatId, message: 'running', localId: 'L1' });
    await tick(60);
    expect(said(firstEvents)).toEqual(['first']);
    // Killed after logging 'first' and before the handled point moved past it.
    leaveTurn(cfg, chatId, 'L1', 'live');

    const secondEvents: unknown[] = [];
    const second = host(
      home,
      {
        async *run() {
          yield { type: 'system', sessionId: 'codex-th1' };
          yield { type: 'assistant', content: 'first', nativeId: 'item-1' }; // replayed
          yield { type: 'assistant', content: 'second', nativeId: 'item-2' };
          yield { type: 'result', sessionId: 'codex-th1' };
        },
      },
      cfg,
      secondEvents,
    );
    second.daemon.startup.hydrate();
    await tick(80);
    expect(said(secondEvents)).toEqual(['second']);
    const log = readFileSync(join(home, 'chats', chatId, 'events.jsonl'), 'utf8');
    expect(log.match(/"content":"first"/g) ?? []).toHaveLength(1);
  });
});
