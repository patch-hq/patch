// What a host does in the first moments after a restart, while a chat's agent is still working under the runner the
// previous host left (spec/02 § Chat sessions: Restarts). Real sessions over real runners and a scripted `claude`
// (fixtures/fake-claude-session.mjs): a message finishes when `release-<its first word>` appears in the chat's folder.

import { afterEach, describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import {
  detachDurableTurns,
  resetDurableTurnsForTest,
  type DurableTurnConfig,
} from '../src/durableTurn.js';
import { fakeAccountService } from '../src/testingAccountService.js';
import { endRunners } from './helpers/runners.js';
import { fakeClaudeSessions } from './support/sessionBackend.js';

const here = dirname(fileURLToPath(import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const silent = pino({ level: 'silent' });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function until(pred: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (pred()) return;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

interface Rig {
  daemon: Daemon;
  events: WireEvent[];
  home: string;
  folder: string;
  cfg: DurableTurnConfig;
  /** Whether each agent process started was taken over from a previous host's runner. */
  attached: boolean[];
}

const rigs: Rig[] = [];

function startHost(rig: Pick<Rig, 'home' | 'cfg' | 'events' | 'attached'>): Daemon {
  return new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(rig.home),
    sdkBackend: fakeClaudeSessions(rig.attached),
    accountService: fakeAccountService(),
    durableTurns: rig.cfg,
    emit: (e) => void rig.events.push(e),
    logger: silent,
    now: () => Date.now(),
    generateChatId: () => 'chat-1',
  });
}

function rig(): Rig {
  const home = mkdtempSync(join('/tmp', 'sro-'));
  const folder = realpathSync(mkdtempSync(join('/tmp', 'srof-')));
  const cfg: DurableTurnConfig = {
    turnsDir: join(home, 'turns'),
    runner: {
      command: process.execPath,
      args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
    },
  };
  const parts = { home, folder, cfg, events: [] as WireEvent[], attached: [] as boolean[] };
  const made = { ...parts, daemon: startHost(parts) };
  rigs.push(made);
  return made;
}

afterEach(async () => {
  for (const r of rigs.splice(0)) {
    await r.daemon.sessionTurns.closeAll('shutdown');
    await endRunners(r.cfg.turnsDir);
    const gone = { recursive: true, force: true, maxRetries: 20, retryDelay: 100 };
    rmSync(r.home, gone);
    rmSync(r.folder, gone);
  }
  resetDurableTurnsForTest();
});

const release = (r: Rig, word: string): void =>
  writeFileSync(join(r.folder, `release-${word}`), '');

/** What each fake process was given, in the order they arrived. */
function received(r: Rig): string[] {
  const file = join(r.folder, 'received.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => {
      const { content } = (JSON.parse(l) as { message: { content: unknown } }).message;
      return typeof content === 'string'
        ? content
        : ((content as Array<{ type: string; text?: string }>).find((b) => b.type === 'text')
            ?.text ?? '');
    });
}

const processesStarted = (r: Rig): number =>
  readFileSync(join(r.folder, 'argv.jsonl'), 'utf8')
    .split('\n')
    .filter((l) => l !== '').length;

/** A chat whose agent is part-way through a message when the host goes away, and the host that replaces it. */
async function interruptedChat(r: Rig, beforeRestart?: (chatId: string) => void) {
  release(r, 'first');
  const chatId = await r.daemon.spawner.spawn({ folder: r.folder, prompt: 'first job' });
  await until(
    () =>
      r.events.some((e) => e.type === 'chat.turn_ended') &&
      r.daemon.chatState.get(chatId)?.activity === 'idle',
    'the first turn to settle',
  );
  void r.daemon.pump.sendInput({ chatId, message: 'running job', localId: 'L1' });
  await until(() => received(r).includes('running job'), 'the agent to begin the message');
  beforeRestart?.(chatId);
  detachDurableTurns();
  resetDurableTurnsForTest();
  const next = startHost(r);
  r.daemon = next;
  return { chatId, next };
}

describe('a host restart while the agent is working', () => {
  // 2026-11-12: an overdue wake loaded before the runner was reattached started its own turn first,
  // took the reattach marker and killed the surviving runner.
  it('an overdue wake must not kill the reattached runner: it fires after the work in hand', async () => {
    const r = rig();
    const { next } = await interruptedChat(r, (chatId) => {
      const dir = join(r.home, 'chats', chatId);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'wake.json'),
        JSON.stringify({
          chatId,
          message: 'check in',
          fireAt: Date.now() - 13 * 60_000,
          createdAt: 0,
        }),
      );
    });
    next.startup.hydrate();
    await until(() => r.attached.length === 2, 'the agent process to be taken over');
    expect(r.attached[1]).toBe(true);
    // The process that was working is the one still working: nothing was started beside it.
    expect(received(r).filter((m) => m === 'running job')).toHaveLength(1);
    expect(processesStarted(r)).toBe(1);

    release(r, 'running');
    release(r, 'check');
    await until(() => received(r).some((m) => m.includes('check in')), 'the wake to be delivered');
    // Nothing was refused on the way: the wake did not try to start a second process beside the one taken over.
    expect(r.events.filter((e) => e.type === 'chat.error')).toEqual([]);
    expect(received(r).filter((m) => m === 'running job')).toHaveLength(1);
    expect(processesStarted(r)).toBe(1);
  }, 60_000);

  // 2026-11-23, a self-update: a message the server held across the restart arrived after auth but before
  // `host.reconciled`. It started a turn at once, which retired the surviving runner and killed its agent.
  it('a message arriving before reconcile queues: nothing starts until the runner is taken over', async () => {
    const r = rig();
    const { chatId, next } = await interruptedChat(r);
    next.startup.hydrate({ deferWorkUntilReconciled: true });
    await next.pump.sendInput({ chatId, message: 'sent during the restart', localId: 'L2' });
    await sleep(150);
    // Held for the server to hand on once the host has reconciled: not written down, not run.
    expect(r.attached).toEqual([false]);
    expect(received(r).some((m) => m.includes('sent during the restart'))).toBe(false);
    expect(
      r.events.some(
        (e) =>
          e.type === 'host.queue_input' &&
          (e as { event?: { localId?: string } }).event?.localId === 'L2',
      ),
    ).toBe(true);

    next.startup.resumeAfterReconciliation();
    await until(() => r.attached.length === 2, 'the agent process to be taken over');
    expect(r.attached[1]).toBe(true);
    expect(processesStarted(r)).toBe(1);
    release(r, 'running');
    await until(
      () => next.chatState.get(chatId)?.activity === 'idle',
      'the carried message to settle',
    );
    expect(received(r).filter((m) => m === 'running job')).toHaveLength(1);
  }, 60_000);
});
