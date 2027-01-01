// A host restart is a blip (spec/02 § Turns outlive the host): the real turn
// runner and a fake claude keep going while the host is torn down and rebuilt,
// and each new host reattaches. Two restarts in a row, starting from a spawn
// prompt, which is the case that used to be killed at the second.

import { afterEach, describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { fakeClaudeSessions } from './support/sessionBackend.js';
import { createMetaStore } from '../src/meta.js';
import {
  agentPidFor,
  detachDurableTurns,
  inspectTurn,
  resetDurableTurnsForTest,
  retireTurn,
  type DurableTurnConfig,
} from '../src/durableTurn.js';
import type { SdkBackend } from '../src/sdkBackend.js';
import { WatchScheduler } from '../src/watch.js';
import { JobRuns } from '../src/jobExec.js';
import { isAlive } from '../src/durableTurn.js';
import type { WireEvent as Wire } from '@patch/wire';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';
import { CONTROL_CONTRACT } from '../src/session/spec.js';

const here = dirname(fileURLToPath(import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const silent = pino({ level: process.env['DBG'] ? 'info' : 'silent' });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function until(pred: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (pred()) return;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

let home: string;
let events: WireEvent[];

function host(backend: SdkBackend, cfg: DurableTurnConfig): Daemon {
  const metaStore = createMetaStore(home);
  return new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: withSessions(backend),
    ...withAvailability(fakeAccountService()),
    durableTurns: cfg,
    emit: (e) => void events.push(e),
    logger: silent,
    now: () => Date.now(),
    generateChatId: () => 'chat-1',
  });
}

/** The previous host goes away: nothing is ended, the next one reattaches. */
function restart(): void {
  detachDurableTurns();
  resetDurableTurnsForTest();
}

afterEach(() => {
  restart();
  // A runner outlives its host, and so would outlive the test.
  const turns = join(home, 'turns');
  if (existsSync(turns)) for (const dir of readdirSync(turns)) retireTurn(join(turns, dir));
});

describe('a host restart is a blip', () => {
  it('keeps a spawn-prompt turn running through two restarts', async () => {
    home = mkdtempSync(join('/tmp', 'pr-'));
    events = [];
    const folder = realpathSync(mkdtempSync(join('/tmp', 'prf-')));
    const cfg: DurableTurnConfig = {
      turnsDir: join(home, 'turns'),
      secret: Buffer.from('a test secret'),
      runner: {
        command: process.execPath,
        args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
      },
    };
    const attached: boolean[] = [];

    const first = host(fakeClaudeSessions(attached), cfg);
    const chatId = await first.spawner.spawn({ folder, prompt: 'long job' });
    await until(() => inspectTurn(cfg, chatId)?.state === 'live', 'the turn to be running');
    await until(() => agentPidFor(cfg, chatId) !== undefined, 'claude to start');
    const pid = agentPidFor(cfg, chatId);
    const runner = inspectTurn(cfg, chatId)?.localId;
    expect(runner).toBeDefined();

    for (const restartNo of [1, 2]) {
      restart();
      const next = host(fakeClaudeSessions(attached), cfg);
      next.startup.hydrate();
      await until(() => attached.length === restartNo + 1, `host ${restartNo + 1} to reattach`);
      expect(attached.at(-1)).toBe(true);
      expect(agentPidFor(cfg, chatId)).toBe(pid);
      expect(inspectTurn(cfg, chatId)?.state).toBe('live');
      expect(inspectTurn(cfg, chatId)?.localId).toBe(runner);
    }

    writeFileSync(join(folder, 'release-long'), '');
    await until(
      () => events.some((e) => e.type === 'chat.message' && e.role === 'assistant'),
      'the turn to finish',
    );

    const users = events.filter((e) => e.type === 'chat.message' && e.role === 'user');
    expect(users).toHaveLength(1);
    expect(events.filter((e) => e.type === 'chat.error')).toEqual([]);
    expect(readFileSync(join(folder, 'received.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1);
  }, 60000);
});

describe('a host restart keeps the other long-running work going', () => {
  it('keeps a watch on the same process, with its output continuous, through two restarts', async () => {
    const home = realpathSync(mkdtempSync(join('/tmp', 'prw-')));
    const delivered: string[] = [];
    const dir = join(home, 'c');
    mkdirSync(dir, { recursive: true });
    const build = (): WatchScheduler =>
      new WatchScheduler({
        deliver: (_c, m) => void delivered.push(m),
        dirForChat: () => dir,
        chatEnv: () => ({}),
        allChatIds: () => ['c'],
        confine: (_c, command, cwd) => ({ argv: ['sh', '-c', command], cwd }),
        now: () => Date.now(),
        logger: silent,
        pollMs: 25,
      });
    let host1 = build();
    const rec = host1.start({
      chatId: 'c',
      command: 'i=0; while [ $i -lt 40 ]; do i=$((i+1)); echo tick $i; sleep 0.1; done',
      description: 'counts',
      timeoutSec: 600,
      cwd: home,
    });
    for (let restart = 1; restart <= 2; restart++) {
      host1.dispose();
      await sleep(400);
      host1 = build();
      host1.loadAll();
      expect(isAlive(rec.pid)).toBe(true);
      expect(host1.list('c')[0]?.pid).toBe(rec.pid);
    }
    await until(() => delivered.length > 0, 'the watch to finish');
    host1.dispose();
    const ticks = readFileSync(rec.outputFile, 'utf8')
      .split('\n')
      .filter((l) => l.startsWith('tick '))
      .map((l) => Number(l.slice(5)));
    expect(ticks).toEqual(Array.from({ length: 40 }, (_v, i) => i + 1));
    expect(delivered).toHaveLength(1);
  }, 30000);

  it('keeps a script job on the same process through two restarts and reports it once', async () => {
    const runDir = realpathSync(mkdtempSync(join('/tmp', 'prj-')));
    const results: Wire[] = [];
    const build = (): JobRuns =>
      new JobRuns({
        runDir,
        emit: (e) => void results.push(e),
        logger: silent,
        chatTokenFor: () => undefined,
        pollMs: 25,
      });
    let jobs = build();
    jobs.start({
      type: 'job.exec_request',
      jobId: 'j1',
      fireId: 'f1',
      folder: runDir,
      command: 'i=0; while [ $i -lt 30 ]; do i=$((i+1)); echo tick $i; sleep 0.1; done',
      timeoutMs: 60_000,
    } as never);
    const pid = JSON.parse(readFileSync(join(runDir, 'f1.json'), 'utf8')).pid as number;
    for (let restart = 1; restart <= 2; restart++) {
      jobs.dispose();
      await sleep(300);
      jobs = build();
      expect(jobs.adopt()).toBe(1);
      expect(isAlive(pid)).toBe(true);
    }
    await until(() => results.length > 0, 'the job result');
    jobs.dispose();
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ type: 'job.exec_result', ok: true, exitCode: 0 });
    expect((results[0] as { stdout: string }).stdout).toContain('tick 30');
  }, 30000);
});

describe('other ways a host goes away', () => {
  const setupLive = () => {
    home = mkdtempSync(join('/tmp', 'pr-'));
    events = [];
    const folder = realpathSync(mkdtempSync(join('/tmp', 'prf-')));
    const cfg: DurableTurnConfig = {
      turnsDir: join(home, 'turns'),
      secret: Buffer.from('a test secret'),
      runner: {
        command: process.execPath,
        args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
      },
    };
    return { folder, cfg, attached: [] as boolean[] };
  };

  it('keeps a turn through a host killed outright, with nothing saved on the way out', async () => {
    const { folder, cfg, attached } = setupLive();
    const first = host(fakeClaudeSessions(attached), cfg);
    const chatId = await first.spawner.spawn({ folder, prompt: 'long job' });
    await until(() => agentPidFor(cfg, chatId) !== undefined, 'claude to start');
    const pid = agentPidFor(cfg, chatId);

    // SIGKILL: no shutdown hook runs, so the handled offset was never saved.
    detachDurableTurns();
    rmSync(join(cfg.turnsDir, chatId, 'consumed.json'), { force: true });
    resetDurableTurnsForTest();

    const next = host(fakeClaudeSessions(attached), cfg);
    next.startup.hydrate();
    await until(() => attached.length === 2, 'the next host to reattach');
    expect(attached[1]).toBe(true);
    expect(agentPidFor(cfg, chatId)).toBe(pid);

    writeFileSync(join(folder, 'release-long'), '');
    await until(
      () => events.some((e) => e.type === 'chat.message' && e.role === 'assistant'),
      'the turn to finish',
    );
    const userMessages = events.filter((e) => e.type === 'chat.message' && e.role === 'user');
    expect(userMessages).toHaveLength(1);
    expect(events.filter((e) => e.type === 'chat.error')).toEqual([]);
    expect(createMetaStore(home).read(chatId)?.lastError ?? null).toBeNull();
  }, 60000);

  it('gives the message to an agent the previous host was killed before reaching', async () => {
    const { folder, cfg, attached } = setupLive();
    const first = host(fakeClaudeSessions(attached), cfg);
    const chatId = await first.spawner.spawn({ folder, prompt: 'long job' });
    await until(() => inspectTurn(cfg, chatId) !== undefined, 'the runner to be started');
    // The host's event loop is held from here, so it is gone before it can say anything to the agent.
    const held = new Int32Array(new SharedArrayBuffer(4));
    while (inspectTurn(cfg, chatId)?.state !== 'live') Atomics.wait(held, 0, 0, 5);
    const pid = agentPidFor(cfg, chatId);
    expect(readFileSync(join(cfg.turnsDir, chatId, 'in.jsonl'), 'utf8')).toBe('');
    restart();

    writeFileSync(join(folder, 'release-long'), '');
    host(fakeClaudeSessions(attached), cfg).startup.hydrate();
    await until(
      () => events.some((e) => e.type === 'chat.message' && e.role === 'assistant'),
      'the turn to finish',
    );
    expect(attached).toEqual([false, true]);
    expect(agentPidFor(cfg, chatId)).toBe(pid);
    expect(readFileSync(join(folder, 'received.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'chat.error')).toEqual([]);
  }, 60000);

  const ask = (d: Daemon, chatId: string, callId = 'call-1') =>
    d.permissions.request(chatId, 'Bash', { command: 'ls' }, undefined, undefined, undefined, {
      callId,
    });
  const ofType = (type: WireEvent['type']) => events.filter((e) => e.type === type);

  it('keeps a card open on an agent it takes over, and gives its call the answer', async () => {
    const { folder, cfg, attached } = setupLive();
    const first = host(fakeClaudeSessions(attached), cfg);
    const chatId = await first.spawner.spawn({ folder, prompt: 'long job' });
    await until(() => agentPidFor(cfg, chatId) !== undefined, 'claude to start');
    void ask(first, chatId);
    const [card] = first.permissions.requestsFor(chatId);

    restart();
    const next = host(fakeClaudeSessions(attached), cfg);
    next.startup.hydrate();
    await until(() => attached.length === 2, 'the next host to reattach');
    expect(next.permissions.snapshot()).toEqual([card]);
    const answer = ask(next, chatId);
    expect(ofType('chat.permission_request')).toHaveLength(1);
    expect(ofType('chat.permission_response')).toEqual([]);
    next.permissions.respond({ requestId: card!.requestId, decision: 'approve' });
    expect(await answer).toMatchObject({ approve: true, by: 'user' });
    writeFileSync(join(folder, 'release-long'), '');
  }, 60000);

  it('keeps an answer given before the agent asks again, through another restart, for that call alone', async () => {
    const { folder, cfg, attached } = setupLive();
    const first = host(fakeClaudeSessions(attached), cfg);
    const chatId = await first.spawner.spawn({ folder, prompt: 'long job' });
    await until(() => agentPidFor(cfg, chatId) !== undefined, 'claude to start');
    void ask(first, chatId);
    const { requestId } = first.permissions.requestsFor(chatId)[0]!;

    restart();
    const second = host(fakeClaudeSessions(attached), cfg);
    second.startup.hydrate();
    await until(() => attached.length === 2, 'the second host to reattach');
    second.permissions.respond({ requestId, decision: 'approve' });

    restart();
    const third = host(fakeClaudeSessions(attached), cfg);
    third.startup.hydrate();
    await until(() => attached.length === 3, 'the third host to reattach');
    expect(third.permissions.hasPending(chatId)).toBe(false);
    void ask(third, chatId, 'call-2');
    expect(third.permissions.hasPending(chatId)).toBe(true);
    expect(await ask(third, chatId)).toMatchObject({ approve: true });
    void ask(third, chatId);
    expect(third.permissions.requestsFor(chatId)).toHaveLength(2);
    writeFileSync(join(folder, 'release-long'), '');
  }, 60000);

  it('loads the live and the snoozed chat among idle, snoozed and live ones, and keeps the others as they were', async () => {
    const { folder, cfg, attached } = setupLive();
    let n = 0;
    const metaStore = createMetaStore(home);
    const make = (): Daemon =>
      new Daemon({
        hostId: 'd1',
        metaStore,
        sdkBackend: fakeClaudeSessions(attached),
        ...withAvailability(fakeAccountService()),
        durableTurns: cfg,
        emit: (e) => void events.push(e),
        logger: silent,
        now: () => Date.now(),
        generateChatId: () => `chat-${++n}`,
      });
    const first = make();
    const idle = await first.spawner.spawn({ folder });
    const snoozed = await first.spawner.spawn({ folder });
    const live = await first.spawner.spawn({ folder, prompt: 'long job' });
    metaStore.update(snoozed, (m) => ({ ...m, snoozedUntil: Date.now() + 3_600_000 }));
    await until(() => agentPidFor(cfg, live) !== undefined, 'claude to start');
    const pid = agentPidFor(cfg, live);

    detachDurableTurns();
    resetDurableTurnsForTest();
    const second = make();
    second.startup.hydrate();
    await until(() => attached.length === 2, 'the live turn to reattach');

    expect(second.chatState.loaded(live)).toBeDefined();
    expect(second.chatState.loaded(idle)).toBeUndefined();
    expect(second.chatState.loaded(snoozed)).toBeDefined();
    expect(agentPidFor(cfg, live)).toBe(pid);
    expect(metaStore.read(snoozed)?.snoozedUntil).toBeGreaterThan(Date.now());
    expect(second.chatState.get(snoozed)?.snoozedUntil).not.toBeNull();
    writeFileSync(join(folder, 'release-long'), '');
    await until(
      () => events.some((e) => e.type === 'chat.message' && e.role === 'assistant'),
      'the turn to finish',
    );
  }, 60000);
});

describe('a process a previous build started', () => {
  const recorded = (dir: string): Record<string, unknown> =>
    JSON.parse(readFileSync(join(dir, 'turn.json'), 'utf8')) as Record<string, unknown>;

  /** An idle process is left by one host, its record rewritten, and the next host is sent a message. */
  async function messageAfterRestart(
    rewrite: (turn: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<{ before: number | undefined; after: number | undefined; attached: boolean[] }> {
    home = mkdtempSync(join('/tmp', 'pr-'));
    events = [];
    const folder = realpathSync(mkdtempSync(join('/tmp', 'prf-')));
    const cfg: DurableTurnConfig = {
      turnsDir: join(home, 'turns'),
      secret: Buffer.from('a test secret'),
      runner: {
        command: process.execPath,
        args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
      },
    };
    const attached: boolean[] = [];
    const received = (): number =>
      readFileSync(join(folder, 'received.jsonl'), 'utf8').trim().split('\n').length;
    const replies = (): number =>
      events.filter((e) => e.type === 'chat.message' && e.role === 'assistant').length;
    writeFileSync(join(folder, 'release-first'), '');
    writeFileSync(join(folder, 'release-second'), '');

    const first = host(fakeClaudeSessions(attached), cfg);
    const chatId = await first.spawner.spawn({ folder, prompt: 'first job' });
    await until(() => replies() === 1, 'the first turn to finish');
    const before = agentPidFor(cfg, chatId);
    const dir = join(cfg.turnsDir, chatId);
    expect(recorded(dir)['controlContract']).toBe(CONTROL_CONTRACT);
    restart();
    writeFileSync(join(dir, 'turn.json'), JSON.stringify(rewrite(recorded(dir))));

    const next = host(fakeClaudeSessions(attached), cfg);
    next.startup.hydrate();
    await until(() => attached.length === 2, 'the next host to reattach');
    void next.intake.sendInput({ chatId, message: 'second job', localId: 'l2' });
    await until(() => replies() === 2, 'the second turn to finish');
    expect(received()).toBe(2);
    expect(events.filter((e) => e.type === 'chat.error')).toEqual([]);
    return { before, after: agentPidFor(cfg, chatId), attached };
  }

  it('is replaced before its next message when its tools speak an older control contract', async () => {
    const { before, after, attached } = await messageAfterRestart((turn) => ({
      ...turn,
      controlContract: CONTROL_CONTRACT - 1,
    }));
    expect(attached).toEqual([false, true, false]);
    expect(after).not.toBe(before);
  }, 60000);

  it('is replaced when it has no record of its control contract', async () => {
    const { before, after, attached } = await messageAfterRestart(
      ({ controlContract: _, ...turn }) => turn,
    );
    expect(attached).toEqual([false, true, false]);
    expect(after).not.toBe(before);
  }, 60000);

  it('takes the next message itself when its tools speak the current contract', async () => {
    const { before, after, attached } = await messageAfterRestart((turn) => turn);
    expect(attached).toEqual([false, true]);
    expect(after).toBe(before);
  }, 60000);
});

describe('a restricted process and an ordinary one, taken over', () => {
  /**
   * One host runs `turns` (true: restricted) and goes, leaving the last one's process. The next host is sent
   * `next`. What each process was started or taken over as, and whether `next` ran in the one left.
   */
  async function afterRestart(
    turns: boolean[],
    next: boolean,
    { unmarked = false, neverBegan = false } = {},
  ): Promise<{ opened: string[]; isSame: boolean }> {
    home = mkdtempSync(join('/tmp', 'pr-'));
    events = [];
    const folder = realpathSync(mkdtempSync(join('/tmp', 'prf-')));
    const cfg: DurableTurnConfig = {
      turnsDir: join(home, 'turns'),
      secret: Buffer.from('a test secret'),
      runner: {
        command: process.execPath,
        args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
      },
    };
    const opened: string[] = [];
    const build = (): Daemon => {
      const backend = fakeClaudeSessions();
      const { openChatSession } = backend;
      return host(
        {
          ...backend,
          openChatSession: (opts) => {
            const how = opts.durableTurn?.attach === undefined ? 'started' : 'taken over';
            opened.push(`${how} ${opts.patchHomeOnly === undefined ? 'ordinary' : 'restricted'}`);
            return openChatSession(opts);
          },
        },
        cfg,
      );
    };
    const run = async (d: Daemon, n: number, restricted: boolean): Promise<void> => {
      writeFileSync(join(folder, `release-m${n}`), '');
      void d.intake.sendInput({
        chatId: 'chat-1',
        message: `m${n} job`,
        localId: `m${n}`,
        ...(restricted ? { restricted: true as const } : {}),
      });
      const replies = () =>
        events.filter((e) => e.type === 'chat.message' && e.role === 'assistant').length;
      await until(() => replies() === n + 1 && !d.sessionTurns.isWorking('chat-1'), `turn ${n}`);
    };

    const first = build();
    const chatId = await first.spawner.spawn({ folder, permissionMode: 'bypassPermissions' });
    for (const [n, restricted] of turns.entries()) await run(first, n, restricted);
    const left = agentPidFor(cfg, chatId);
    const ledger = first.sessionTurns.ledgerPathOf(chatId, first.events.branchIdFor(chatId));
    restart();
    const rewrite = (path: string, change: (json: string) => string): void =>
      writeFileSync(path, change(readFileSync(path, 'utf8')));
    if (unmarked) {
      rewrite(join(cfg.turnsDir, chatId, 'turn.json'), (json) => {
        const { restricted: _, ...older } = JSON.parse(json) as Record<string, unknown>;
        return JSON.stringify(older);
      });
    }
    // As when the last message was withdrawn after its process started and before the agent began it.
    if (neverBegan) {
      rewrite(ledger, (json) => {
        const kept = JSON.parse(json) as { entries: Record<string, unknown>[] };
        const { took: _, ...last } = kept.entries.at(-1)!;
        return JSON.stringify({
          ...kept,
          entries: [...kept.entries.slice(0, -1), { ...last, state: 'cancelled' }],
        });
      });
    }

    const second = build();
    second.startup.hydrate();
    await until(() => opened.at(-1)!.startsWith('taken over'), 'the next host to reattach');
    await run(second, turns.length, next);
    expect(events.filter((e) => e.type === 'chat.error')).toEqual([]);
    return { opened: opened.slice(turns.length), isSame: agentPidFor(cfg, chatId) === left };
  }

  it.each([
    ['a restricted one takes a restricted message', [false, true], true, true, 'restricted'],
    [
      'a restricted one is replaced for an ordinary message',
      [false, true],
      false,
      false,
      'restricted',
    ],
    ['an ordinary one takes an ordinary message', [true, false], false, true, 'ordinary'],
    [
      'an ordinary one is replaced for a restricted message',
      [true, false],
      true,
      false,
      'ordinary',
    ],
  ] as const)(
    '%s',
    async (_what, turns, next, isSame, was) => {
      const after = await afterRestart([...turns], next);
      expect(after).toEqual({
        opened: [
          `taken over ${was}`,
          ...(isSame ? [] : [`started ${next ? 'restricted' : 'ordinary'}`]),
        ],
        isSame,
      });
    },
    60000,
  );

  it.each([true, false])(
    'an ordinary one whose message never began is known for what it is (next restricted: %s)',
    async (next) => {
      const after = await afterRestart([false, true, false], next, { neverBegan: true });
      expect(after).toEqual({
        opened: ['taken over ordinary', ...(next ? ['started restricted'] : [])],
        isSame: !next,
      });
    },
    60000,
  );

  it.each([
    ['restricted', [false, true], true, false],
    ['restricted', [false, true], false, false],
    ['ordinary', [true, false], true, false],
    ['ordinary', [true, false], false, true],
  ] as const)(
    'one an older build left after a turn that was %s takes no restricted message (%j, then %s)',
    async (_was, turns, next, isSame) => {
      expect((await afterRestart([...turns], next, { unmarked: true })).isSame).toBe(isSame);
    },
    60000,
  );
});

describe('start-up retires a turn directory no owed turn claims', () => {
  it('loads an idle chat whose runner is still on disk, so its session takes the runner back rather than ending it', async () => {
    home = mkdtempSync(join('/tmp', 'pr-'));
    events = [];
    const folder = realpathSync(mkdtempSync(join('/tmp', 'prf-')));
    const cfg: DurableTurnConfig = {
      turnsDir: join(home, 'turns'),
      secret: Buffer.from('a test secret'),
      runner: { command: 'unused', args: [] },
    };
    const first = host(withSessions({ async *run() {} }), cfg);
    const chatId = await first.spawner.spawn({ folder });
    const dir = join(cfg.turnsDir, chatId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'turn.json'), JSON.stringify({ chatId, localId: 'old' }));
    writeFileSync(join(dir, 'exit.json'), '{"code":0,"signal":null}');
    first.shutdown();

    const second = host(withSessions({ async *run() {} }), cfg);
    second.startup.hydrate();
    expect(second.chatState.loaded(chatId)).toBeDefined();
  });
});
