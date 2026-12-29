// `chat.moved` (spec/04 § Moving to another host): the host the chat goes to takes it up and numbers its
// entries from the server's `nextSeq`; every other host stops it, ends its runner and forgets it. A host that
// restarts afterwards must never find the chat's runner again.

import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, writeFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pino from 'pino';
import type { ChatMovedEvent, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import {
  agentPidFor,
  detachDurableTurns,
  inspectTurn,
  isAlive,
  resetDurableTurnsForTest,
  type DurableTurnConfig,
} from '../src/durableTurn.js';
import type { HostSettings } from '../src/hostSettings.js';
import { createMetaStore } from '../src/meta.js';
import { createSpecialThreadsHost } from '../src/specialThreadsHost.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { fakeClaudeSessions } from './support/sessionBackend.js';
import { withSessions } from './support/sessions.js';

const here = dirname(fileURLToPath(import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const silent = pino({ level: 'silent' });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const MANAGER = 'thread_manager';

async function until(pred: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (pred()) return;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

interface Setup {
  home: string;
  cfg: DurableTurnConfig;
  events: WireEvent[];
  forwarded: WireEvent[];
}

function setup(): Setup {
  const home = realpathSync(mkdtempSync(join('/tmp', 'pm-')));
  return {
    home,
    events: [],
    forwarded: [],
    cfg: {
      turnsDir: join(home, 'turns'),
      secret: Buffer.from('a test secret'),
      runner: {
        command: process.execPath,
        args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
      },
    },
  };
}

/** A host over the shared home, with the Manager's host wiring as the link builds it. */
function host(s: Setup, hostId: string, attached: boolean[] = []) {
  const daemon = new Daemon({
    hostId,
    metaStore: createMetaStore(s.home),
    sdkBackend: withSessions(fakeClaudeSessions(attached)),
    ...withAvailability(fakeAccountService()),
    durableTurns: s.cfg,
    emit: (e) => void s.events.push(e),
    logger: silent,
    now: () => Date.now(),
    generateChatId: () => 'chat-1',
  });
  const specialThreads = createSpecialThreadsHost({
    hostId,
    patchHome: s.home,
    settings: {} as HostSettings,
    metaStore: daemon.metaStore,
    daemon: () => daemon,
    forward: (e) => void s.forwarded.push(e),
    logger: silent,
  });
  return { daemon, specialThreads };
}

const moved = (toHostId: string, nextSeq: number, chatId = MANAGER): ChatMovedEvent => ({
  type: 'chat.moved',
  chatId,
  toHostId,
  nextSeq,
});

afterEach(() => resetDurableTurnsForTest());

describe('a host the chat moved to', () => {
  it('creates the chat, numbers it from nextSeq and announces it', async () => {
    const s = setup();
    const { daemon, specialThreads } = host(s, 'd1');
    await specialThreads.handleMoved(moved('d1', 40));
    expect(daemon.chatState.require(MANAGER).nextSeq).toBe(40);
    expect(daemon.metaStore.read(MANAGER)?.nextSeq).toBe(40);
    expect(daemon.chatEvents.nextSeq(MANAGER)).toBe(40);
    expect(s.forwarded.map((e) => e.type)).toEqual(['chat.spawned', 'chat.state']);
  });

  it('runs where the server says, and never goes back in numbering when told again', async () => {
    const s = setup();
    const { daemon, specialThreads } = host(s, 'd1');
    const folder = realpathSync(mkdtempSync(join('/tmp', 'pmf-')));
    await specialThreads.handleMoved({ ...moved('d1', 40), folder });
    await specialThreads.handleMoved(moved('d1', 10));
    expect(daemon.chatState.require(MANAGER)).toMatchObject({ folder, nextSeq: 40 });
  });

  it('moves a chat it already holds to the new folder', async () => {
    const s = setup();
    const { daemon, specialThreads } = host(s, 'd1');
    await specialThreads.handleMoved(moved('d1', 5));
    const folder = realpathSync(mkdtempSync(join('/tmp', 'pmf-')));
    await specialThreads.handleMoved({ ...moved('d1', 5), folder });
    expect(daemon.chatState.require(MANAGER).folder).toBe(folder);
    expect(daemon.metaStore.read(MANAGER)?.folder).toBe(folder);
  });

  it('has the chat’s switched-off tools off, whatever it kept from before', async () => {
    const s = setup();
    const { daemon, specialThreads } = host(s, 'd1');
    await specialThreads.handleMoved({ ...moved('d1', 5), disabledTools: ['Bash'] });
    expect(daemon.chatState.require(MANAGER).disabledTools).toEqual(['Bash']);
    expect(daemon.metaStore.read(MANAGER)?.disabledTools).toEqual(['Bash']);
    // A server that says nothing of them changes nothing.
    await specialThreads.handleMoved(moved('d1', 6));
    expect(daemon.chatState.require(MANAGER).disabledTools).toEqual(['Bash']);
    await specialThreads.handleMoved({ ...moved('d1', 7), disabledTools: [] });
    expect(daemon.metaStore.read(MANAGER)?.disabledTools).toBeUndefined();
  });

  it('continues on the branch the chat was on, with no session', async () => {
    const s = setup();
    const { daemon, specialThreads } = host(s, 'd1');
    const b0 = {
      branchId: `${MANAGER}-b0`,
      parentBranchId: null,
      forkFromSeq: null,
      label: 'main',
      createdAt: 1,
    };
    const b1 = {
      branchId: `${MANAGER}-b1`,
      parentBranchId: b0.branchId,
      forkFromSeq: 2,
      label: 'edit 1',
      createdAt: 2,
    };
    await specialThreads.handleMoved(moved('d1', 5));
    daemon.metaStore.update(MANAGER, (m) => ({ ...m, sessionId: 'old-session' }));
    await specialThreads.handleMoved({
      ...moved('d1', 9),
      track: { branches: [b0, b1], activeBranchId: b1.branchId },
    });
    const meta = daemon.metaStore.read(MANAGER);
    expect(meta?.activeBranchId).toBe(b1.branchId);
    expect(meta?.branches.map((b) => b.branchId)).toEqual([b0.branchId, b1.branchId]);
    expect(meta?.sessionId).toBeUndefined();
    expect(daemon.chatState.require(MANAGER).sessionId).toBeUndefined();
  });

  it('refuses an active branch that is not in the list', async () => {
    const { specialThreads } = host(setup(), 'd1');
    const b0 = {
      branchId: `${MANAGER}-b0`,
      parentBranchId: null,
      forkFromSeq: null,
      label: 'main',
      createdAt: 1,
    };
    await expect(
      specialThreads.handleMoved({
        ...moved('d1', 0),
        track: { branches: [b0], activeBranchId: 'nope' },
      }),
    ).rejects.toThrow(/not one of its branches/);
  });

  it('refuses a chat that cannot move by its id', async () => {
    const { specialThreads } = host(setup(), 'd1');
    await expect(specialThreads.handleMoved(moved('d1', 0, 'some-chat'))).rejects.toThrow(
      /not a chat that moves/,
    );
  });
});

describe('a host the chat moved away from', () => {
  async function runningChat(s: Setup, restarts = 0) {
    const first = host(s, 'd1');
    await first.specialThreads.handleMoved(moved('d1', 0));
    void first.daemon.intake.sendInput({ chatId: MANAGER, message: 'long job', localId: 'l1' });
    await until(() => inspectTurn(s.cfg, MANAGER)?.state === 'live', 'the turn to run');
    await until(() => agentPidFor(s.cfg, MANAGER) !== undefined, 'claude to start');
    const pid = agentPidFor(s.cfg, MANAGER)!;
    for (let i = 0; i < restarts; i++) {
      detachDurableTurns();
      resetDurableTurnsForTest();
    }
    return { first, pid };
  }

  it('stops the turn, kills the runner and forgets the chat', async () => {
    const s = setup();
    const { first, pid } = await runningChat(s);
    await first.specialThreads.handleMoved(moved('d2', 7));
    expect(first.daemon.chatState.has(MANAGER)).toBe(false);
    expect(inspectTurn(s.cfg, MANAGER)).toBeUndefined();
    await until(() => !isAlive(pid), 'claude to be gone');
    expect(existsSync(join(s.home, 'chats', MANAGER))).toBe(false);
    expect(readdirSync(join(s.home, 'moved'))).toHaveLength(1);
  }, 60000);

  it('leaves at once from a turn whose agent ignores interrupts, and says nothing more of the chat', async () => {
    const s = setup();
    const first = host(s, 'd1');
    await first.specialThreads.handleMoved(moved('d1', 0));
    writeFileSync(join(s.home, 'threads', 'manager', 'deaf'), '');
    void first.daemon.intake.sendInput({ chatId: MANAGER, message: 'long job', localId: 'l1' });
    await until(() => agentPidFor(s.cfg, MANAGER) !== undefined, 'claude to start');
    const pid = agentPidFor(s.cfg, MANAGER)!;
    const before = s.events.length;
    const started = Date.now();
    await first.specialThreads.handleMoved(moved('d2', 7));
    expect(Date.now() - started).toBeLessThan(5000);
    expect(isAlive(pid)).toBe(false);
    expect(inspectTurn(s.cfg, MANAGER)).toBeUndefined();
    await sleep(300);
    expect(s.events.slice(before).filter((e) => 'chatId' in e && e.chatId === MANAGER)).toEqual([]);
  }, 60000);

  it('deletes at once from a turn whose agent ignores interrupts', async () => {
    const s = setup();
    const { daemon } = host(s, 'd1');
    const folder = realpathSync(mkdtempSync(join('/tmp', 'prf-')));
    writeFileSync(join(folder, 'deaf'), '');
    const chatId = await daemon.spawner.spawn({ folder, prompt: 'long job' });
    await until(() => agentPidFor(s.cfg, chatId) !== undefined, 'claude to start');
    const pid = agentPidFor(s.cfg, chatId)!;
    const started = Date.now();
    await daemon.lifecycle.setDeleted(chatId, true);
    expect(Date.now() - started).toBeLessThan(5000);
    await until(() => !isAlive(pid), 'claude to be gone');
  }, 60000);

  it('is not found again by a host that restarts afterwards', async () => {
    const s = setup();
    const { first, pid } = await runningChat(s);
    await first.specialThreads.handleMoved(moved('d2', 7));
    detachDurableTurns();
    resetDurableTurnsForTest();
    const attached: boolean[] = [];
    const next = host(s, 'd1', attached);
    next.daemon.startup.hydrate();
    await sleep(300);
    expect(attached).toEqual([]);
    expect(next.daemon.chatState.loaded(MANAGER)).toBeUndefined();
    expect(inspectTurn(s.cfg, MANAGER)).toBeUndefined();
    expect(isAlive(pid)).toBe(false);
  }, 60000);

  it('ends a runner no session holds yet when told after a restart', async () => {
    const s = setup();
    const { pid } = await runningChat(s, 1);
    const attached: boolean[] = [];
    const next = host(s, 'd1', attached);
    next.daemon.startup.hydrate({ deferWorkUntilReconciled: true });
    await next.specialThreads.handleMoved(moved('d2', 7));
    expect(attached).toEqual([]);
    expect(inspectTurn(s.cfg, MANAGER)).toBeUndefined();
    await until(() => !isAlive(pid), 'claude to be gone');
    expect(next.daemon.chatState.has(MANAGER)).toBe(false);
  }, 60000);

  it('leaves quietly a chat it does not hold', async () => {
    const { specialThreads } = host(setup(), 'd1');
    await expect(specialThreads.handleMoved(moved('d2', 7))).resolves.toBeUndefined();
  });
});
