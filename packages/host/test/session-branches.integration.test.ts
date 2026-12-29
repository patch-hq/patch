// A branch of a chat has a session of its own (spec/02 § Chat sessions): its own ledger, its own agent
// process under its own runner, its own idle deadline. Runs the real sessions over real runners and a
// scripted `claude` (fixtures/fake-claude-session.mjs): a message finishes when `release-<its first word>`
// appears in the chat's folder, and the process reports the session id it was started on.

import { afterEach, describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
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
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { sideAt } from './forkPointFromLog.js';
import { readBack } from './helpers/readBack.js';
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

function startHost(
  rig: Pick<Rig, 'home' | 'folder' | 'cfg' | 'events' | 'attached'>,
  idleCloseMs?: number,
): Daemon {
  return new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(rig.home),
    sdkBackend: fakeClaudeSessions(rig.attached),
    ...withAvailability(fakeAccountService()),
    durableTurns: rig.cfg,
    ...(idleCloseMs !== undefined ? { sessionIdleCloseMs: idleCloseMs } : {}),
    emit: (e) => void rig.events.push(e),
    logger: silent,
    now: () => Date.now(),
    generateChatId: () => 'chat-1',
  });
}

function rig(idleCloseMs?: number): Rig {
  const home = mkdtempSync(join('/tmp', 'sb-'));
  const folder = realpathSync(mkdtempSync(join('/tmp', 'sbf-')));
  const cfg: DurableTurnConfig = {
    turnsDir: join(home, 'turns'),
    secret: Buffer.from('a test secret'),
    runner: {
      command: process.execPath,
      args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
    },
  };
  const parts = { home, folder, cfg, events: [] as WireEvent[], attached: [] as boolean[] };
  const made = { ...parts, daemon: startHost(parts, idleCloseMs) };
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

/** The argument list of each fake process started, in order. */
function argvs(r: Rig): string[][] {
  return readFileSync(join(r.folder, 'argv.jsonl'), 'utf8')
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as string[]);
}

const flag = (argv: string[], name: string): string | undefined => argv[argv.indexOf(name) + 1];

const texts = (events: WireEvent[], role: 'user' | 'assistant'): string[] =>
  events
    .filter((e): e is Extract<WireEvent, { type: 'chat.message' }> => e.type === 'chat.message')
    .filter((e) => e.role === role)
    .map((e) => e.content);

/** A chat that has had one turn on its main track, idle, with its first message to hang a side thread off. */
async function chatWithOneTurn(r: Rig): Promise<{ chatId: string; userSeq: number }> {
  release(r, 'first');
  const chatId = await r.daemon.spawner.spawn({ folder: r.folder, prompt: 'first job' });
  await until(
    () =>
      r.events.some((e) => e.type === 'chat.turn_ended') &&
      r.daemon.chatState.get(chatId)?.activity === 'idle',
    'the first turn to settle',
  );
  const user = readBack(r.daemon, chatId).find(
    (e) => e.type === 'chat.message' && e.role === 'user',
  ) as { seq: number };
  return { chatId, userSeq: user.seq };
}

const sideBranchOf = (r: Rig, chatId: string): string =>
  r.daemon.branches.graph(chatId).branches.find((b) => b.parentBranchId !== null)!.branchId;

const stateOf = (r: Rig, chatId: string, branchId: string): string | undefined =>
  (
    r.daemon.sessionTurns as unknown as {
      registry: { get(c: string, b: string): { state: string } | undefined };
    }
  ).registry.get(chatId, branchId)?.state;

describe('a message to a branch while the main track is busy', () => {
  it('runs in a second process: both work at once and neither disturbs the other', async () => {
    const r = rig();
    const { chatId, userSeq } = await chatWithOneTurn(r);

    void r.daemon.intake.sendInput({ chatId, message: 'second job', localId: 'M2' });
    await until(() => received(r).includes('second job'), 'the main track to take its message');
    const side = sideAt(r.daemon, {
      chatId,
      seq: userSeq,
      message: 'sidequest one',
      localId: 'S1',
    });
    await until(() => received(r).includes('sidequest one'), 'the side branch to take its message');
    const sideId = sideBranchOf(r, chatId);

    expect(r.attached).toEqual([false, false]);
    expect(readdirSync(r.cfg.turnsDir).sort()).toEqual([chatId, sideId]);
    const chatDir = dirname(r.daemon.metaStore.pathFor(chatId));
    expect(readdirSync(chatDir).filter((f) => f.startsWith('session'))).toEqual(
      expect.arrayContaining(['session.json', `session.${sideId}.json`]),
    );
    expect(r.daemon.turnControl.isRunning(chatId, sideId)).toBe(true);

    release(r, 'sidequest');
    await side;
    expect(texts(readBack(r.daemon, chatId, { branchId: sideId }), 'assistant')).toContain(
      'done sidequest',
    );
    // The main track is still in its own turn, untouched by the side branch finishing.
    expect(r.daemon.chatState.get(chatId)?.activity).toBe('running');
    expect(texts(readBack(r.daemon, chatId), 'assistant')).toEqual(['done first']);

    release(r, 'second');
    await until(
      () => r.daemon.chatState.get(chatId)?.activity === 'idle',
      'the main turn to settle',
    );
    expect(texts(readBack(r.daemon, chatId), 'assistant')).toEqual(['done first', 'done second']);
    expect(texts(readBack(r.daemon, chatId), 'user')).not.toContain('sidequest one');
    expect(texts(readBack(r.daemon, chatId, { branchId: sideId }), 'user')).toEqual([
      'first job',
      'sidequest one',
    ]);
  }, 60_000);

  it("starts the fork's own process with the fork options, on a new session", async () => {
    const r = rig();
    const { chatId, userSeq } = await chatWithOneTurn(r);
    release(r, 'sidequest');
    await sideAt(r.daemon, { chatId, seq: userSeq, message: 'sidequest one', localId: 'S1' });

    const [main, side] = argvs(r);
    expect(flag(main!, '--session-id')).toBeDefined();
    expect(main).not.toContain('--fork-session');
    expect(side).toContain('--fork-session');
    expect(flag(side!, '--resume')).toBe(flag(main!, '--session-id'));
    expect(flag(side!, '--resume-session-at')).toBeDefined();
    const newSession = flag(side!, '--session-id')!;
    expect(newSession).not.toBe(flag(main!, '--session-id'));
    const sideId = sideBranchOf(r, chatId);
    expect(r.daemon.branches.sessionOf(chatId, sideId)).toBe(newSession);
    // The chat's own session is still the main track's.
    expect(r.daemon.chatState.get(chatId)?.sessionId).toBe(flag(main!, '--session-id'));
    expect(r.daemon.branches.graph(chatId).activeBranchId).not.toBe(sideId);
  }, 60_000);

  it('a second message to a busy branch joins its running turn, in the branch’s process', async () => {
    const r = rig();
    const { chatId, userSeq } = await chatWithOneTurn(r);
    writeFileSync(join(r.folder, 'merge'), '');
    const side = sideAt(r.daemon, {
      chatId,
      seq: userSeq,
      message: 'sidequest one',
      localId: 'S1',
    });
    await until(() => received(r).includes('sidequest one'), 'the side branch to take its message');
    const sideId = sideBranchOf(r, chatId);

    await r.daemon.intake.sendInput({
      chatId,
      branchId: sideId,
      message: 'and more',
      localId: 'S2',
    });
    await until(
      () => texts(readBack(r.daemon, chatId, { branchId: sideId }), 'user').includes('and more'),
      'the second message to be recorded on the branch',
    );
    release(r, 'sidequest');
    await side;
    expect(argvs(r)).toHaveLength(2);
    expect(texts(readBack(r.daemon, chatId, { branchId: sideId }), 'assistant')).toContain(
      'done sidequest',
    );
  }, 60_000);
});

describe('switching the active branch', () => {
  it('closes nothing: the branch’s session takes the next message in the process it has', async () => {
    const r = rig();
    const { chatId, userSeq } = await chatWithOneTurn(r);
    release(r, 'sidequest');
    await sideAt(r.daemon, { chatId, seq: userSeq, message: 'sidequest one', localId: 'S1' });
    const sideId = sideBranchOf(r, chatId);
    const rootId = r.daemon.branches.graph(chatId).activeBranchId;

    await r.daemon.branches.switchTo(chatId, sideId);
    expect(stateOf(r, chatId, rootId)).toBe('idle');
    expect(stateOf(r, chatId, sideId)).toBe('idle');
    expect(r.attached).toEqual([false, false]);

    release(r, 'again');
    await r.daemon.intake.sendInput({ chatId, message: 'again here', localId: 'M3' });
    expect(r.attached).toEqual([false, false]);
    expect(argvs(r)).toHaveLength(2);
    expect(texts(readBack(r.daemon, chatId), 'assistant')).toContain('done again');
    // Now the chat's own track, its turn settles the chat.
    expect(r.daemon.chatState.get(chatId)?.activity).toBe('idle');
  }, 60_000);
});

describe('a branch’s session idles on its own deadline', () => {
  it('closes after its own idle time, whatever the other branch is doing', async () => {
    const r = rig(1500);
    const { chatId, userSeq } = await chatWithOneTurn(r);
    const rootId = r.daemon.branches.graph(chatId).activeBranchId;
    await sleep(700);
    release(r, 'sidequest');
    await sideAt(r.daemon, { chatId, seq: userSeq, message: 'sidequest one', localId: 'S1' });
    const sideId = sideBranchOf(r, chatId);

    await until(
      () => stateOf(r, chatId, rootId) === 'closed',
      'the main session to reach its deadline',
    );
    expect(stateOf(r, chatId, sideId)).toBe('idle');
    await until(
      () => stateOf(r, chatId, sideId) === 'closed',
      'the side session to reach its deadline',
    );
    expect(r.daemon.sessionTurns.isOpen(chatId)).toBe(false);

    // The next message to the side branch starts a new process that resumes its session.
    release(r, 'later');
    await r.daemon.intake.sendInput({
      chatId,
      branchId: sideId,
      message: 'later on',
      localId: 'S2',
    });
    const [, side, resumed] = argvs(r);
    expect(flag(resumed!, '--resume')).toBe(flag(side!, '--session-id'));
    expect(resumed).not.toContain('--fork-session');
  }, 60_000);

  it('is closed under memory pressure like any other session, the quietest first', async () => {
    const r = rig();
    const { chatId, userSeq } = await chatWithOneTurn(r);
    release(r, 'sidequest');
    await sideAt(r.daemon, { chatId, seq: userSeq, message: 'sidequest one', localId: 'S1' });
    const sideId = sideBranchOf(r, chatId);
    const rootId = r.daemon.branches.graph(chatId).activeBranchId;

    expect(await r.daemon.sessionTurns.releaseMemory()).toBe(chatId);
    expect(stateOf(r, chatId, rootId)).toBe('closed');
    expect(stateOf(r, chatId, sideId)).toBe('idle');
    expect(await r.daemon.sessionTurns.releaseMemory()).toBe(chatId);
    expect(await r.daemon.sessionTurns.releaseMemory()).toBeUndefined();
  }, 60_000);
});

describe('stopping a branch', () => {
  it('ends its turn and nothing else', async () => {
    const r = rig();
    const { chatId, userSeq } = await chatWithOneTurn(r);
    void r.daemon.intake.sendInput({ chatId, message: 'second job', localId: 'M2' });
    await until(() => received(r).includes('second job'), 'the main track to take its message');
    const side = sideAt(r.daemon, {
      chatId,
      seq: userSeq,
      message: 'sidequest one',
      localId: 'S1',
    });
    await until(() => received(r).includes('sidequest one'), 'the side branch to take its message');
    const sideId = sideBranchOf(r, chatId);

    await r.daemon.sessionTurns.stopBranch(chatId, sideId, 'user');
    await side;
    const sideEnds = r.daemon.chatLog
      .read(chatId)
      .filter((e) => e.branchId === sideId && e.rec.k === 'turn.end')
      .map((e) => (e.rec as { outcome: string }).outcome);
    expect(sideEnds).toEqual(['stopped']);
    expect(r.daemon.turnControl.isRunning(chatId, sideId)).toBe(false);
    expect(r.daemon.chatState.get(chatId)?.activity).toBe('running');

    release(r, 'second');
    await until(
      () => r.daemon.chatState.get(chatId)?.activity === 'idle',
      'the main turn to settle',
    );
    expect(texts(readBack(r.daemon, chatId), 'assistant')).toEqual(['done first', 'done second']);
    expect(texts(readBack(r.daemon, chatId, { branchId: sideId }), 'assistant')).not.toContain(
      'done sidequest',
    );
  }, 60_000);

  it('stopping the chat ends every branch', async () => {
    const r = rig();
    const { chatId, userSeq } = await chatWithOneTurn(r);
    void r.daemon.intake.sendInput({ chatId, message: 'second job', localId: 'M2' });
    await until(() => received(r).includes('second job'), 'the main track to take its message');
    const side = sideAt(r.daemon, {
      chatId,
      seq: userSeq,
      message: 'sidequest one',
      localId: 'S1',
    });
    await until(() => received(r).includes('sidequest one'), 'the side branch to take its message');
    const sideId = sideBranchOf(r, chatId);

    await r.daemon.sessionTurns.stopOthers(chatId, 'user');
    await r.daemon.stopChat(chatId, 'user');
    await side;
    expect(r.daemon.turnControl.isRunning(chatId, sideId)).toBe(false);
    await until(() => r.daemon.chatState.get(chatId)?.activity === 'idle', 'the chat to rest');
    expect(texts(readBack(r.daemon, chatId), 'assistant')).toEqual(['done first']);
  }, 60_000);
});

describe('a host restart', () => {
  it('reattaches each branch to the runner it left, and runs nothing twice', async () => {
    const r = rig();
    const { chatId, userSeq } = await chatWithOneTurn(r);
    void sideAt(r.daemon, { chatId, seq: userSeq, message: 'sidequest one', localId: 'S1' });
    await until(() => received(r).includes('sidequest one'), 'the side branch to take its message');
    const sideId = sideBranchOf(r, chatId);

    detachDurableTurns();
    resetDurableTurnsForTest();
    const next = startHost(r);
    r.daemon = next;
    next.startup.hydrate();
    await until(() => r.attached.length === 4, 'both branches to reattach');
    expect(r.attached.slice(2)).toEqual([true, true]);
    expect(next.turnControl.isRunning(chatId, sideId)).toBe(true);

    release(r, 'sidequest');
    await until(
      () =>
        texts(readBack(next, chatId, { branchId: sideId }), 'assistant').includes('done sidequest'),
      'the side turn to finish on the new host',
    );
    expect(received(r).filter((m) => m === 'sidequest one')).toHaveLength(1);
    expect(texts(readBack(next, chatId, { branchId: sideId }), 'assistant')).toEqual([
      'done sidequest',
    ]);
    expect(argvs(r)).toHaveLength(2);
  }, 60_000);
});
