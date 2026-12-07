// A host restart is a blip (spec/02 § Turns outlive the host): the real turn
// runner and a fake claude keep going while the host is torn down and rebuilt,
// and each new host reattaches. Two restarts in a row, starting from a spawn
// prompt, which is the case that used to be killed at the second.

import { afterEach, describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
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
import { createMetaStore } from '../src/meta.js';
import {
  agentPidFor,
  DurableTurn,
  detachDurableTurns,
  inspectTurn,
  resetDurableTurnsForTest,
  type DurableTurnConfig,
} from '../src/durableTurn.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import { CodexBackend } from '../src/codexBackend.js';
import { CodexClient } from '../src/codexClient.js';
import { CodexSessions } from '../src/codexSessions.js';
import type { DurableCodexProcess } from '../src/codexDurable.js';
import { WatchScheduler } from '../src/watch.js';
import { JobRuns } from '../src/jobExec.js';
import { isAlive } from '../src/durableTurn.js';
import type { WireEvent as Wire } from '@patch/wire';
import { fakeAccountService } from '../src/testingAccountService.js';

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

/** A backend that runs each turn the way the SDK does: through a real DurableTurn and runner. */
function fakeClaudeBackend(prompts: string[], attached: boolean[]): SdkBackend {
  return {
    async *run(opts): AsyncGenerator<SdkEnvelope> {
      prompts.push(opts.prompt);
      attached.push(opts.durableTurn?.attach !== undefined);
      if (!opts.durableTurn) throw new Error('test backend needs a durable turn');
      const turn = new DurableTurn(opts.durableTurn);
      const proc = turn.spawn({
        command: process.execPath,
        args: [resolve(here, 'fixtures/fake-claude.mjs')],
        cwd: opts.cwd,
        env: { ...process.env },
        signal: new AbortController().signal,
      });
      const queue: Array<Record<string, unknown>> = [];
      let buf = '';
      let ended = false;
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (c: string) => {
        buf += c;
        let nl = buf.indexOf('\n');
        while (nl !== -1) {
          const msg = JSON.parse(buf.slice(0, nl)) as Record<string, unknown>;
          turn.plan(msg);
          queue.push(msg);
          buf = buf.slice(nl + 1);
          nl = buf.indexOf('\n');
        }
      });
      proc.once('exit', () => (ended = true));
      const send = (o: unknown): void => void proc.stdin.write(`${JSON.stringify(o)}\n`);
      send({
        type: 'control_request',
        request_id: 'init',
        request: { subtype: 'initialize', hooks: null },
      });
      send({ type: 'user', message: { role: 'user', content: opts.prompt } });
      for (;;) {
        const msg = queue.shift();
        if (!msg) {
          if (ended) break;
          await sleep(10);
          continue;
        }
        if (msg['type'] === 'assistant') {
          yield { type: 'assistant', content: String(msg['text']), sessionId: 'sess' };
        } else if (msg['type'] === 'result') {
          yield { type: 'result', sessionId: 'sess' };
        }
      }
      turn.release();
    },
  };
}

let home: string;
let events: WireEvent[];

function host(backend: SdkBackend, cfg: DurableTurnConfig): Daemon {
  const metaStore = createMetaStore(home);
  return new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: backend,
    accountService: fakeAccountService(),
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
  resetDurableTurnsForTest();
});

describe('a host restart is a blip', () => {
  it('keeps a spawn-prompt turn running through two restarts', async () => {
    home = mkdtempSync(join('/tmp', 'pr-'));
    events = [];
    const folder = realpathSync(mkdtempSync(join('/tmp', 'prf-')));
    const cfg: DurableTurnConfig = {
      turnsDir: join(home, 'turns'),
      runner: {
        command: process.execPath,
        args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
      },
    };
    const prompts: string[] = [];
    const attached: boolean[] = [];

    const first = host(fakeClaudeBackend(prompts, attached), cfg);
    const chatId = await first.spawner.spawn({ folder, prompt: 'long job' });
    await until(() => inspectTurn(cfg, chatId)?.state === 'live', 'the turn to be running');
    await until(() => agentPidFor(cfg, chatId) !== undefined, 'claude to start');
    const pid = agentPidFor(cfg, chatId);

    // One identity: the id the turn was accepted under is on the owed-turn
    // record and on the turn directory, and they are the same id.
    const owedId = (): string | undefined =>
      createMetaStore(home).read(chatId)?.pendingTurn?.localId;
    const turnId = inspectTurn(cfg, chatId)?.localId;
    expect(turnId).toBeDefined();
    expect(owedId()).toBe(turnId);

    for (const restartNo of [1, 2]) {
      restart();
      const next = host(fakeClaudeBackend(prompts, attached), cfg);
      next.startup.hydrate();
      await until(() => attached.length === restartNo + 1, `host ${restartNo + 1} to reattach`);
      expect(attached.at(-1)).toBe(true);
      expect(agentPidFor(cfg, chatId)).toBe(pid);
      expect(inspectTurn(cfg, chatId)?.state).toBe('live');
      expect(inspectTurn(cfg, chatId)?.localId).toBe(turnId);
      expect(owedId()).toBe(turnId);
    }

    writeFileSync(join(folder, 'go'), '');
    await until(() => !existsSync(join(cfg.turnsDir, chatId)), 'the turn to finish');

    const users = events.filter((e) => e.type === 'chat.message' && e.role === 'user');
    expect(users).toHaveLength(1);
    expect(
      events.filter((e) => e.type === 'chat.state' && (e as { interrupted?: boolean }).interrupted),
    ).toEqual([]);
    expect(prompts.every((p) => p === 'long job')).toBe(true);
  }, 60000);
});

describe('a host restart keeps the other long-running work going', () => {
  it('keeps a Codex turn on the same app-server through two restarts', async () => {
    const root = mkdtempSync(join('/tmp', 'prc-'));
    const cwd = join(root, 'cwd');
    mkdirSync(cwd);
    const config: DurableTurnConfig = {
      turnsDir: join(root, 'turns'),
      runner: {
        command: process.execPath,
        args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
      },
    };
    const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
    const accounts: any = {
      resolveChosen: async () => ({ accountId: 'a' }),
      turnClient: async (_id: string, durable?: DurableCodexProcess) => {
        const client = new CodexClient({
          home: join(root, 'codex-home'),
          executable: resolve(here, 'fixtures/fake-codex.mjs'),
          credentialStore: 'existing',
          ...(durable ? { durable } : {}),
        });
        await client.start();
        return client;
      },
      releaseTurnClient: async (c: CodexClient) => c.close(),
      markExhausted: () => undefined,
      refresh: async () => undefined,
    };
    const backend = new CodexBackend(accounts, new CodexSessions(root, silent));
    const run = (
      attach: { consumed: any } | undefined,
      approve: () => Promise<{ approve: boolean }>,
    ) =>
      backend.run({
        prompt: 'go',
        cwd,
        chatId: 'c1',
        model: 'gpt',
        permissionMode: 'default',
        oauthAccessToken: '',
        abortController: new AbortController(),
        durableTurn: { config, chatId: 'c1', localId: 'L1', log, ...(attach ? { attach } : {}) },
        onPermissionRequest: approve,
      } as any);
    const pump = (gen: AsyncIterable<SdkEnvelope>, into: SdkEnvelope[]): void =>
      void (async () => {
        for await (const e of gen) into.push(e);
      })();

    let asked = 0;
    const never = async (): Promise<{ approve: boolean }> => {
      asked += 1;
      return new Promise(() => undefined);
    };
    pump(run(undefined, never), []);
    await until(() => asked === 1, 'the approval to be asked');
    const pid = agentPidFor(config, 'c1');
    expect(pid).toBeDefined();

    // Restart 1: the turn is still waiting on the user; the next host asks again.
    detachDurableTurns();
    await sleep(100);
    resetDurableTurnsForTest();
    pump(run({ consumed: inspectTurn(config, 'c1')?.consumed ?? null }, never), []);
    await until(() => asked === 2, 'the approval to be asked again');
    expect(agentPidFor(config, 'c1')).toBe(pid);

    // Restart 2, then the user answers: the same app-server finishes the turn.
    detachDurableTurns();
    await sleep(100);
    resetDurableTurnsForTest();
    const third: SdkEnvelope[] = [];
    for await (const e of run(
      { consumed: inspectTurn(config, 'c1')?.consumed ?? null },
      async () => ({
        approve: true,
      }),
    ))
      third.push(e);
    await until(() => !existsSync(join(config.turnsDir, 'c1')), 'the turn directory to go');
    expect(third.filter((e) => e.type === 'assistant').map((e: any) => e.content)).toEqual([
      'second:accept',
    ]);
  }, 60000);

  it('keeps a watch on the same process, with its output continuous, through two restarts', async () => {
    const home = realpathSync(mkdtempSync(join('/tmp', 'prw-')));
    const delivered: string[] = [];
    const dir = join(home, 'c');
    mkdirSync(dir, { recursive: true });
    const build = (): WatchScheduler =>
      new WatchScheduler({
        deliver: (_c, m) => void delivered.push(m),
        dirForChat: () => dir,
        allChatIds: () => ['c'],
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
      new JobRuns({ runDir, emit: (e) => void results.push(e), logger: silent, pollMs: 25 });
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
      runner: {
        command: process.execPath,
        args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
      },
    };
    return { folder, cfg, prompts: [] as string[], attached: [] as boolean[] };
  };

  it('keeps a turn through a host killed outright, with nothing saved on the way out', async () => {
    const { folder, cfg, prompts, attached } = setupLive();
    const first = host(fakeClaudeBackend(prompts, attached), cfg);
    const chatId = await first.spawner.spawn({ folder, prompt: 'long job' });
    await until(() => agentPidFor(cfg, chatId) !== undefined, 'claude to start');
    const pid = agentPidFor(cfg, chatId);

    // SIGKILL: no shutdown hook runs, so the handled offset was never saved.
    detachDurableTurns();
    rmSync(join(cfg.turnsDir, chatId, 'consumed.json'), { force: true });
    resetDurableTurnsForTest();

    const next = host(fakeClaudeBackend(prompts, attached), cfg);
    next.startup.hydrate();
    await until(() => attached.length === 2, 'the next host to reattach');
    expect(attached[1]).toBe(true);
    expect(agentPidFor(cfg, chatId)).toBe(pid);

    writeFileSync(join(folder, 'go'), '');
    await until(() => !existsSync(join(cfg.turnsDir, chatId)), 'the turn to finish');
    const userMessages = events.filter((e) => e.type === 'chat.message' && e.role === 'user');
    expect(userMessages).toHaveLength(1);
    expect(
      events.filter((e) => e.type === 'chat.state' && (e as { interrupted?: boolean }).interrupted),
    ).toEqual([]);
    expect(createMetaStore(home).read(chatId)?.interrupted).not.toBe(true);
  }, 60000);

  it('loads the live and the interrupted chat among idle, snoozed, interrupted and live ones, and keeps the others as they were', async () => {
    const { folder, cfg, prompts, attached } = setupLive();
    let n = 0;
    const metaStore = createMetaStore(home);
    const make = (): Daemon =>
      new Daemon({
        hostId: 'd1',
        metaStore,
        sdkBackend: fakeClaudeBackend(prompts, attached),
        accountService: fakeAccountService(),
        durableTurns: cfg,
        emit: (e) => void events.push(e),
        logger: silent,
        now: () => Date.now(),
        generateChatId: () => `chat-${++n}`,
      });
    const first = make();
    const idle = await first.spawner.spawn({ folder });
    const snoozed = await first.spawner.spawn({ folder });
    const interrupted = await first.spawner.spawn({ folder });
    const live = await first.spawner.spawn({ folder, prompt: 'long job' });
    metaStore.update(snoozed, (m) => ({ ...m, snoozedUntil: Date.now() + 3_600_000 }));
    metaStore.update(interrupted, (m) => ({ ...m, interrupted: true }));
    await until(() => agentPidFor(cfg, live) !== undefined, 'claude to start');
    const pid = agentPidFor(cfg, live);

    detachDurableTurns();
    resetDurableTurnsForTest();
    const second = make();
    second.startup.hydrate();
    await until(() => attached.length === 2, 'the live turn to reattach');

    expect(second.chatState.loaded(live)).toBeDefined();
    // Interrupted waits on a Continue, which needs the chat loaded to act on.
    expect(second.chatState.loaded(interrupted)).toBeDefined();
    expect(second.chatState.loaded(idle)).toBeUndefined();
    expect(second.chatState.loaded(snoozed)).toBeDefined();
    expect(agentPidFor(cfg, live)).toBe(pid);
    expect(metaStore.read(interrupted)?.interrupted).toBe(true);
    expect(metaStore.read(snoozed)?.snoozedUntil).toBeGreaterThan(Date.now());
    expect(second.chatState.get(snoozed)?.snoozedUntil).not.toBeNull();
    writeFileSync(join(folder, 'go'), '');
    await until(() => !existsSync(join(cfg.turnsDir, live)), 'the turn to finish');
  }, 60000);
});

describe('start-up retires a turn directory no owed turn claims', () => {
  it('ends the directory of an idle chat that is not loaded at start', async () => {
    home = mkdtempSync(join('/tmp', 'pr-'));
    events = [];
    const folder = realpathSync(mkdtempSync(join('/tmp', 'prf-')));
    const cfg: DurableTurnConfig = {
      turnsDir: join(home, 'turns'),
      runner: { command: 'unused', args: [] },
    };
    const first = host({ async *run() {} }, cfg);
    const chatId = await first.spawner.spawn({ folder });
    const dir = join(cfg.turnsDir, chatId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'turn.json'), JSON.stringify({ chatId, localId: 'old' }));
    writeFileSync(join(dir, 'exit.json'), '{"code":0,"signal":null}');
    first.shutdown();

    const second = host({ async *run() {} }, cfg);
    second.startup.hydrate();
    expect(second.chatState.loaded(chatId)).toBeUndefined();
    expect(existsSync(dir)).toBe(false);
  });
});
