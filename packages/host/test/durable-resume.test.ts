// A host restart finds a turn still running under its runner: it reattaches to
// that turn instead of re-sending it as "cut off" (spec/02 § Turns outlive the
// host). A turn with no runner left is cut off as before.

import { describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import pino from 'pino';
import { CONTINUE_TEXT } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore, type MetaStore } from '../src/meta.js';
import type { DurableTurnConfig } from '../src/durableTurn.js';
import type { SdkBackend, SdkRunOptions } from '../src/sdkBackend.js';
import { fakeAccountService } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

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
    sdkBackend: withSessions(backend),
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
  const firstBackend: SdkBackend = withSessions({
    async *run() {
      await new Promise<void>((r) => gates.push(r));
      yield { type: 'result', sessionId: 'sess' };
    },
  });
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
  const secondBackend: SdkBackend = withSessions({
    async *run(opts) {
      seen.push(opts);
      yield { type: 'result', sessionId: 'sess2' };
    },
  });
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
  const done: SdkBackend = withSessions({
    async *run() {
      yield { type: 'result', sessionId: 'sess' };
    },
  });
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
    withSessions({
      async *run(opts: SdkRunOptions) {
        seen.push(opts);
        yield { type: 'result', sessionId: 'sess2' };
      },
    }),
    cfg,
  );
  second.daemon.startup.hydrate();
  await tick(60);
  return { seen, dir, chatId, second };
}

describe('resuming a turn that outlived the host', () => {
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

  // A per-turn runner from before sessions cannot be adopted by a session: it is ended, and the turn it
  // was running is continued on the provider's session, with no stop reported and nothing sent twice.
  it('a per-turn runner left by the previous version is ended and its turn continued, not stopped', async () => {
    const stand = (): ChildProcess =>
      spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        detached: true,
        stdio: 'ignore',
      });
    const runner = stand();
    const claude = stand();
    try {
      const { seen, dir, secondEvents } = await interruptedChat('live', (cfg, chatId) => {
        writeFileSync(
          join(cfg.turnsDir, chatId, 'runner.json'),
          JSON.stringify({ pid: runner.pid, claudePid: claude.pid, protocol: 2 }),
        );
      });
      expect(seen.map((o) => [o.prompt, o.resumeSessionId])).toEqual([[CONTINUE_TEXT, 'sess']]);
      expect(existsSync(dir)).toBe(false);
      const events = secondEvents as Array<{
        type: string;
        role?: string;
        content?: string;
        error?: { code: string };
      }>;
      expect(
        events.filter((e) => e.type === 'chat.message' && e.role === 'user').map((e) => e.content),
      ).toEqual([CONTINUE_TEXT]);
      expect(events.filter((e) => e.type === 'chat.error')).toEqual([]);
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

  it('a runner that had exited by then is continued the same way', async () => {
    const { seen, secondEvents } = await interruptedChat('exited');
    expect(seen.map((o) => o.prompt)).toEqual([CONTINUE_TEXT]);
    expect(
      (secondEvents as Array<{ type: string }>).filter((e) => e.type === 'chat.error'),
    ).toEqual([]);
  });

  it('ends a turn directory that belongs to no owed turn', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-dres-'));
    const cfg: DurableTurnConfig = {
      turnsDir: join(home, 'turns'),
      runner: { command: 'unused', args: [] },
    };
    const dir = leaveTurn(cfg, 'ghost-chat', 'L9', 'exited');
    const backend: SdkBackend = withSessions({ async *run() {} });
    host(home, backend, cfg).daemon.startup.hydrate();
    await tick(30);
    expect(existsSync(dir)).toBe(false);
  });

  it('does not start a turn under a runner when none is configured', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-dres-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-dresf-')));
    const seen: SdkRunOptions[] = [];
    const backend: SdkBackend = withSessions({
      async *run(opts) {
        seen.push(opts);
        yield { type: 'result', sessionId: 's' };
      },
    });
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions(backend),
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
  it('does not stop the retiring of the other leftovers, and is logged with its chat and path', async () => {
    const lines: Array<Record<string, unknown>> = [];
    const logger = pino(
      { level: 'error' },
      { write: (l: string) => void lines.push(JSON.parse(l) as Record<string, unknown>) },
    );
    const dead = { pid: 2 ** 22 + 12345, claudePid: null };
    let good = '';
    await interruptedChat(
      'lost',
      (cfg) => {
        // Sorts before and after: the bad one must not stop the later one.
        const bad = leaveTurn(cfg, 'a-orphan', 'X', 'lost');
        writeFileSync(join(bad, 'runner.json'), '{"pid": 12');
        good = leaveTurn(cfg, 'z-orphan', 'Y', 'lost');
        writeFileSync(join(good, 'runner.json'), JSON.stringify(dead));
      },
      logger,
    );
    expect(existsSync(good)).toBe(false);
    expect(lines.some((l) => l.chatId === 'a-orphan' && String(l.dir).includes('a-orphan'))).toBe(
      true,
    );
  });
});
