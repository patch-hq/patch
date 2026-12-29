// Turns outlive the host (spec/02 § Turns outlive the host): a real runner
// process, a fake claude, and a second `ClaudeRunner` standing in for the host
// that comes up after a restart.

import { afterEach, describe, expect, it } from 'vitest';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir, uptime } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { connect, createServer } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { SpawnedProcess } from '@anthropic-ai/claude-agent-sdk';
import {
  ClaudeRunner,
  detachDurableTurns,
  inspectTurn,
  mapHookIds,
  OFFSET_FIELD,
  resetDurableTurnsForTest,
  retireTurn,
  tagLine,
  versionDirsInUse,
  type DurableTurnConfig,
} from '../src/durableTurn.js';
import { RUNNER_PROTOCOL, RUNNER_SOCKET } from '../src/turnRunner.js';
import { pruneOldVersions } from '../src/update/prune.js';

const here = dirname(fileURLToPath(import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function configIn(root: string): DurableTurnConfig {
  return {
    turnsDir: join(root, 'turns'),
    secret: Buffer.from('a test secret'),
    runner: {
      command: process.execPath,
      args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
    },
  };
}

const spawnOpts = {
  command: process.execPath,
  args: [resolve(here, 'fixtures/fake-claude.mjs')],
  cwd: '',
  env: { ...process.env } as Record<string, string | undefined>,
  signal: new AbortController().signal,
};

/** Drive a SpawnedProcess the way the SDK does: lines in, lines out. */
function drive(proc: SpawnedProcess) {
  const lines: Array<Record<string, unknown>> = [];
  let buf = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (c: string) => {
    buf += c;
    let nl = buf.indexOf('\n');
    while (nl !== -1) {
      lines.push(JSON.parse(buf.slice(0, nl)) as Record<string, unknown>);
      buf = buf.slice(nl + 1);
      nl = buf.indexOf('\n');
    }
  });
  const exited = new Promise<void>((r) => proc.once('exit', () => r()));
  return {
    lines,
    exited,
    send: (o: unknown): void => void proc.stdin.write(`${JSON.stringify(o)}\n`),
    until: async (pred: () => boolean, what: string): Promise<void> => {
      for (let i = 0; i < 400; i++) {
        if (pred()) return;
        await sleep(25);
      }
      throw new Error(`timed out waiting for ${what}`);
    },
  };
}

const initialize = (id: string) => ({
  type: 'control_request',
  request_id: id,
  request: { subtype: 'initialize', hooks: null },
});
const prompt = { type: 'user', message: { role: 'user', content: 'hi' } };
const texts = (lines: Array<Record<string, unknown>>): unknown[] =>
  lines.filter((l) => l['type'] === 'assistant').map((l) => l['text']);

async function until(pred: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
}

let root: string;
function fresh(): { cfg: DurableTurnConfig; cwd: string } {
  root = mkdtempSync(join(tmpdir(), 'patch-durable-'));
  const cwd = join(root, 'cwd');
  mkdirSync(cwd);
  return { cfg: configIn(root), cwd };
}

afterEach(() => {
  resetDurableTurnsForTest();
});

describe('a durable turn', () => {
  it('runs claude under a runner and removes its directory once the runner is gone', async () => {
    const { cfg, cwd } = fresh();
    const turn = new ClaudeRunner({ config: cfg, chatId: 'c1', localId: 'L1', log });
    const d = drive(turn.spawn({ ...spawnOpts, cwd }));
    d.send(initialize('r1'));
    d.send(prompt);
    await d.until(() => texts(d.lines).includes('a1'), 'a1');
    expect(inspectTurn(cfg, 'c1')?.state).toBe('live');
    writeFileSync(join(cwd, 'go'), '');
    await d.until(() => d.lines.some((l) => l['type'] === 'result'), 'result');
    d.send({ type: 'control_request', request_id: 'x', request: { subtype: 'noop' } });
    await d.exited;
    turn.release();
    expect(texts(d.lines)).toEqual(['a1', 'a2']);
    await until(() => !existsSync(turn.dir), 'the directory to go');
  }, 20000);

  it('takes nothing from a connection that is not the host’s', async () => {
    const { cfg, cwd } = fresh();
    const turn = new ClaudeRunner({ config: cfg, chatId: 'c1', localId: 'L1', log });
    const d = drive(turn.spawn({ ...spawnOpts, cwd }));
    d.send(initialize('r1'));
    d.send(prompt);
    await d.until(() => texts(d.lines).includes('a1'), 'a1');
    for (const first of [[], [{ t: 'host', key: 'guessed' }]]) {
      const stranger = connect(join(turn.dir, RUNNER_SOCKET));
      const dropped = new Promise((r) => stranger.once('close', r));
      stranger.on('error', () => undefined);
      const planted = { t: 'in', line: JSON.stringify({ type: 'user', planted: true }) };
      for (const frame of [...first, planted, { t: 'kill', signal: 'SIGKILL' }])
        stranger.write(`${JSON.stringify(frame)}\n`);
      await dropped;
    }
    expect(readFileSync(join(turn.dir, 'in.jsonl'), 'utf8')).not.toContain('planted');
    writeFileSync(join(cwd, 'go'), '');
    await d.until(() => d.lines.some((l) => l['type'] === 'result'), 'result');
    turn.release();
    await d.exited;
  }, 20000);

  it('survives the host going away and is picked up, without repeats, by the next one', async () => {
    const { cfg, cwd } = fresh();
    const first = new ClaudeRunner({
      config: cfg,
      chatId: 'c2',
      localId: 'L2',
      accountId: 'work',
      log,
    });
    const d1 = drive(first.spawn({ ...spawnOpts, cwd }));
    d1.send(initialize('r1'));
    d1.send(prompt);
    await d1.until(() => texts(d1.lines).includes('a1'), 'a1');
    const a1 = d1.lines.find((l) => l['text'] === 'a1');
    const offset = a1?.[OFFSET_FIELD] as number;
    expect(offset).toBeGreaterThan(0);
    // The host handled a1, then went down.
    first.noteConsumed(offset, true);
    detachDurableTurns();
    resetDurableTurnsForTest();
    expect(inspectTurn(cfg, 'c2')).toMatchObject({
      state: 'live',
      localId: 'L2',
      accountId: 'work',
      consumed: { offset, envelopes: -1 },
    });

    // The runner and claude carry on with no host; claude finishes meanwhile.
    writeFileSync(join(cwd, 'go'), '');
    await sleep(300);

    const disk = inspectTurn(cfg, 'c2');
    const second = new ClaudeRunner({
      config: cfg,
      chatId: 'c2',
      localId: 'L2',
      attach: { consumed: disk?.consumed ?? null },
      log,
    });
    const d2 = drive(second.spawn({ ...spawnOpts, cwd }));
    d2.send(initialize('NEW'));
    d2.send(prompt);
    await d2.exited;
    // claude was not re-initialised or re-prompted: its first answer comes back
    // under the new request id, the prompt is dropped, and everything it has
    // said replays with offsets the new host skips by.
    const init = d2.lines.find((l) => l['type'] === 'control_response');
    expect((init?.['response'] as { request_id: string }).request_id).toBe('NEW');
    expect(readFileSync(join(cwd, 'prompted'), 'utf8')).toBe('1');
    expect(texts(d2.lines)).toEqual(['a1', 'a2']);
    const plans = d2.lines.map((l) => second.plan(l).skip);
    expect(plans[d2.lines.findIndex((l) => l['text'] === 'a1')]).toBe(-1);
    expect(plans[d2.lines.findIndex((l) => l['text'] === 'a2')]).toBe(0);
    second.release();
    await until(() => !existsSync(second.dir), 'the directory to go');
  }, 30000);

  it('can be reattached after claude has already exited', async () => {
    const { cfg, cwd } = fresh();
    const first = new ClaudeRunner({ config: cfg, chatId: 'c3', localId: 'L3', log });
    const d1 = drive(first.spawn({ ...spawnOpts, cwd }));
    d1.send(initialize('r1'));
    d1.send(prompt);
    await d1.until(() => texts(d1.lines).includes('a1'), 'a1');
    detachDurableTurns();
    resetDurableTurnsForTest();
    writeFileSync(join(cwd, 'go'), '');
    for (let i = 0; i < 200 && inspectTurn(cfg, 'c3')?.state !== 'exited'; i++) await sleep(25);
    expect(inspectTurn(cfg, 'c3')?.state).toBe('exited');

    const second = new ClaudeRunner({
      config: cfg,
      chatId: 'c3',
      localId: 'L3',
      attach: { consumed: null },
      log,
    });
    const d2 = drive(second.spawn({ ...spawnOpts, cwd }));
    d2.send(initialize('NEW'));
    await d2.exited;
    expect(texts(d2.lines)).toEqual(['a1', 'a2']);
    expect(d2.lines.some((l) => l['type'] === 'result')).toBe(true);
    second.release();
  }, 30000);

  it('reattaching to a finished turn leaves the SDK nothing it would throw on when it writes the prompt', async () => {
    // Lived failure (8 Nov 2026): the SDK writes the user prompt right after
    // `initialize`. Its transport throws "Cannot write to terminated process"
    // when `process.exitCode !== null` and stdin is still open — and replaying
    // a finished turn sets exitCode at once. The turn then died with a banner.
    const { cfg, cwd } = fresh();
    const first = new ClaudeRunner({ config: cfg, chatId: 'c3w', localId: 'L3w', log });
    const d1 = drive(first.spawn({ ...spawnOpts, cwd }));
    d1.send(initialize('r1'));
    d1.send(prompt);
    await d1.until(() => texts(d1.lines).includes('a1'), 'a1');
    detachDurableTurns();
    resetDurableTurnsForTest();
    writeFileSync(join(cwd, 'go'), '');
    for (let i = 0; i < 200 && inspectTurn(cfg, 'c3w')?.state !== 'exited'; i++) await sleep(25);

    const second = new ClaudeRunner({
      config: cfg,
      chatId: 'c3w',
      localId: 'L3w',
      attach: { consumed: null },
      log,
    });
    const proc = second.spawn({ ...spawnOpts, cwd });
    const d2 = drive(proc);
    d2.send(initialize('NEW'));
    const sdkWouldThrow = (): boolean =>
      !proc.stdin.writableEnded && (proc.killed || proc.exitCode !== null);
    expect(sdkWouldThrow()).toBe(false);
    d2.send(prompt);
    await d2.exited;
    expect(sdkWouldThrow()).toBe(false);
    second.release();
  }, 30000);

  it('keeps runner.log when the runner dies without reporting claude exit', async () => {
    const { cfg, cwd } = fresh();
    const turn = new ClaudeRunner({ config: cfg, chatId: 'c7', localId: 'L7', log });
    const proc = turn.spawn({ ...spawnOpts, cwd });
    proc.on('error', () => undefined);
    const d = drive(proc);
    d.send(initialize('r1'));
    d.send(prompt);
    await d.until(() => texts(d.lines).includes('a1'), 'a1');
    const info = JSON.parse(readFileSync(join(turn.dir, 'runner.json'), 'utf8')) as {
      pid: number;
      claudePid: number;
    };
    writeFileSync(join(turn.dir, 'runner.log'), 'runner stderr marker\n');
    process.kill(info.pid, 'SIGKILL');
    await d.exited;
    const kept = join(root, 'turn-failures');
    const files = readdirSync(kept);
    expect(files).toHaveLength(1);
    expect(readFileSync(join(kept, files[0] as string), 'utf8')).toContain('runner stderr marker');
  }, 30000);

  it('a claude that exits with no result keeps its stderr', async () => {
    const { cfg, cwd } = fresh();
    const turn = new ClaudeRunner({ config: cfg, chatId: 'c8', localId: 'L8', log });
    const d = drive(turn.spawn({ ...spawnOpts, cwd }));
    d.send(initialize('r1'));
    d.send(prompt);
    await d.until(() => texts(d.lines).includes('a1'), 'a1');
    writeFileSync(join(cwd, 'die'), '');
    await d.exited;
    expect(d.lines.some((l) => l['type'] === 'result')).toBe(false);
    await until(() => existsSync(join(root, 'turn-failures')), 'the kept log');
    turn.release();
    const kept = join(root, 'turn-failures');
    const files = readdirSync(kept);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/-stopped\.log$/);
    expect(readFileSync(join(kept, files[0] as string), 'utf8')).toContain(
      'fake claude stderr marker',
    );
  }, 30000);

  it('retireTurn ends a runner and claude and removes the directory', async () => {
    const { cfg, cwd } = fresh();
    const turn = new ClaudeRunner({ config: cfg, chatId: 'c4', localId: 'L4', log });
    const d = drive(turn.spawn({ ...spawnOpts, cwd }));
    d.send(initialize('r1'));
    d.send(prompt);
    await d.until(() => texts(d.lines).includes('a1'), 'a1');
    const info = JSON.parse(readFileSync(join(turn.dir, 'runner.json'), 'utf8')) as {
      pid: number;
      claudePid: number;
    };
    detachDurableTurns();
    retireTurn(turn.dir);
    await sleep(200);
    expect(existsSync(turn.dir)).toBe(false);
    for (const pid of [info.pid, info.claudePid]) {
      expect(() => process.kill(pid, 0)).toThrow();
    }
  }, 20000);

  it('a runner retired before it connected ends as killed, not as an unexplained runner exit', async () => {
    const { cfg, cwd } = fresh();
    const idle = join(root, 'idle-runner.mjs');
    writeFileSync(
      idle,
      "require('node:fs').writeFileSync(process.argv[2] + '/runner.json', JSON.stringify({ pid: process.pid }));\nsetInterval(() => undefined, 1000);\n",
    );
    const idlePath = idle.replace(/\.mjs$/, '.cjs');
    renameSync(idle, idlePath);
    const turn = new ClaudeRunner({
      config: { ...cfg, runner: { command: process.execPath, args: [idlePath] } },
      chatId: 'c-retired',
      localId: 'L1',
      log,
    });
    const proc = turn.spawn({ ...spawnOpts, cwd });
    const errors: Error[] = [];
    proc.on('error', (e) => errors.push(e));
    const ended = new Promise<void>((r) => proc.once('exit', () => r()));
    for (let i = 0; i < 200 && !existsSync(join(turn.dir, 'runner.json')); i++) await sleep(25);
    retireTurn(turn.dir);
    await ended;
    expect(errors).toEqual([]);
  }, 20000);

  it('a runner whose directory was removed ends as killed, not as an unexplained runner exit', async () => {
    const { cfg, cwd } = fresh();
    const idle = join(root, 'idle2-runner.cjs');
    writeFileSync(
      idle,
      "require('node:fs').writeFileSync(process.argv[2] + '/runner.json', JSON.stringify({ pid: process.pid }));\nsetInterval(() => undefined, 1000);\n",
    );
    const turn = new ClaudeRunner({
      config: { ...cfg, runner: { command: process.execPath, args: [idle] } },
      chatId: 'c-gone',
      localId: 'L1',
      log,
    });
    const proc = turn.spawn({ ...spawnOpts, cwd });
    const errors: Error[] = [];
    proc.on('error', (e) => errors.push(e));
    const ended = new Promise<void>((r) => proc.once('exit', () => r()));
    for (let i = 0; i < 200 && !existsSync(join(turn.dir, 'runner.json')); i++) await sleep(25);
    const pid = JSON.parse(readFileSync(join(turn.dir, 'runner.json'), 'utf8')).pid as number;
    rmSync(turn.dir, { recursive: true, force: true });
    process.kill(pid, 'SIGKILL');
    await ended;
    expect(errors).toEqual([]);
  }, 8000);

  it('says why a runner that died before claude ran died, from its log', async () => {
    const { cfg, cwd } = fresh();
    const dying = join(root, 'dying-runner.mjs');
    writeFileSync(dying, "console.error('turn-runner: fatal: kaboom-reason'); process.exit(1);\n");
    const turn = new ClaudeRunner({
      config: { ...cfg, runner: { command: process.execPath, args: [dying] } },
      chatId: 'c-dead',
      localId: 'L1',
      log,
    });
    const proc = turn.spawn({ ...spawnOpts, cwd });
    const err = await new Promise<Error>((r) => proc.once('error', r));
    expect(err.message).toContain('exited (1)');
    expect(err.message).toContain('kaboom-reason');
    turn.release();
  }, 20000);

  it('reports a turn whose runner was killed as lost', () => {
    const { cfg } = fresh();
    const dir = join(cfg.turnsDir, 'c5');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'turn.json'), JSON.stringify({ chatId: 'c5', localId: 'L5' }));
    writeFileSync(join(dir, 'runner.json'), JSON.stringify({ pid: 2 ** 22 + 1, claudePid: null }));
    expect(inspectTurn(cfg, 'c5')?.state).toBe('lost');
  });
});

describe('a runner record from before a reboot', () => {
  it('is lost even when its pid now belongs to another process and the socket file remains', () => {
    const { cfg } = fresh();
    const dir = join(cfg.turnsDir, 'rb1');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'turn.json'), JSON.stringify({ chatId: 'rb1', localId: 'L' }));
    const info = join(dir, 'runner.json');
    writeFileSync(info, JSON.stringify({ pid: process.pid, claudePid: null }));
    writeFileSync(join(dir, 's'), '');
    expect(inspectTurn(cfg, 'rb1')?.state).toBe('live');
    const old = new Date(Date.now() - (uptime() + 3600) * 1000);
    utimesSync(info, old, old);
    expect(inspectTurn(cfg, 'rb1')?.state).toBe('lost');
  });
});

describe('runner protocol version', () => {
  it('a runner states its protocol in runner.json, and the host reads it', async () => {
    const { cfg, cwd } = fresh();
    const turn = new ClaudeRunner({ config: cfg, chatId: 'p1', localId: 'LP', log });
    const d = drive(turn.spawn({ ...spawnOpts, cwd }));
    d.send(initialize('r1'));
    d.send(prompt);
    await d.until(() => texts(d.lines).includes('a1'), 'a1');
    expect(JSON.parse(readFileSync(join(turn.dir, 'runner.json'), 'utf8')).protocol).toBe(
      RUNNER_PROTOCOL,
    );
    expect(inspectTurn(cfg, 'p1')?.protocol).toBe(RUNNER_PROTOCOL);
    detachDurableTurns();
    resetDurableTurnsForTest();
    writeFileSync(join(cwd, 'go'), '');
    for (let i = 0; i < 200 && inspectTurn(cfg, 'p1')?.state !== 'exited'; i++) await sleep(25);
  }, 30000);

  it('a runner from before the field speaks protocol 1', () => {
    const { cfg } = fresh();
    const dir = join(cfg.turnsDir, 'p2');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'turn.json'), JSON.stringify({ chatId: 'p2' }));
    writeFileSync(join(dir, 'runner.json'), JSON.stringify({ pid: process.pid, claudePid: null }));
    writeFileSync(join(dir, 's'), '');
    expect(inspectTurn(cfg, 'p2')?.protocol).toBe(1);
  });

  it('reattaches to a protocol-1 runner, which only sends frames to a client that attached', async () => {
    const { cfg, cwd } = fresh();
    const dir = join(cfg.turnsDir, 'p4');
    mkdirSync(dir, { recursive: true });
    const say = (o: unknown): string => `${JSON.stringify(o)}\n`;
    writeFileSync(join(dir, 'turn.json'), JSON.stringify({ chatId: 'p4', localId: 'Lp4' }));
    // The runner stays up until the test says it has finished.
    const runner = spawn('sleep', ['30']);
    writeFileSync(join(dir, 'runner.json'), JSON.stringify({ pid: runner.pid, claudePid: null }));
    writeFileSync(
      join(dir, 'out.jsonl'),
      say({
        type: 'control_response',
        response: { subtype: 'success', request_id: 'r1', response: {} },
      }) + say({ type: 'assistant', text: 'a1' }),
    );
    const attached: Array<{ t: string; from: number }> = [];
    const server = createServer((sock) => {
      sock.on('data', (chunk) => {
        const frames = String(chunk)
          .trimEnd()
          .split('\n')
          .map((frame) => JSON.parse(frame) as { t: string; from: number });
        attached.push(...frames.filter(({ t }) => t === 'attach'));
        if (attached.length === 0) return;
        const finish = async (): Promise<void> => {
          await sleep(100);
          appendFileSync(join(dir, 'out.jsonl'), say({ type: 'assistant', text: 'a2' }));
          sock.write(say({ t: 'out', line: 'a2', end: 0 }));
          await sleep(100);
          appendFileSync(join(dir, 'out.jsonl'), say({ type: 'result', text: 'done' }));
          writeFileSync(join(dir, 'exit.json'), JSON.stringify({ code: 0, signal: null }));
          runner.kill();
          sock.end(say({ t: 'exit', code: 0, signal: null }));
        };
        void finish();
      });
    });
    await new Promise<void>((r) => server.listen(join(dir, 's'), r));
    try {
      const turn = new ClaudeRunner({
        config: cfg,
        chatId: 'p4',
        localId: 'Lp4',
        attach: { consumed: null },
        log,
      });
      const d = drive(turn.spawn({ ...spawnOpts, cwd }));
      d.send(initialize('NEW'));
      d.send(prompt);
      await d.exited;
      expect(attached).toEqual([{ t: 'attach', from: 0 }]);
      expect(texts(d.lines)).toEqual(['a1', 'a2']);
      expect(d.lines.some((l) => l['type'] === 'result')).toBe(true);
      turn.release();
    } finally {
      runner.kill();
      server.close();
    }
  }, 30000);

  it('refuses, loudly, to reattach to a runner speaking a protocol it does not know', () => {
    const { cfg, cwd } = fresh();
    const dir = join(cfg.turnsDir, 'p3');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'turn.json'), JSON.stringify({ chatId: 'p3' }));
    writeFileSync(
      join(dir, 'runner.json'),
      JSON.stringify({ pid: process.pid, protocol: 999, claudePid: null }),
    );
    writeFileSync(join(dir, 's'), '');
    const turn = new ClaudeRunner({
      config: cfg,
      chatId: 'p3',
      localId: 'Lp3',
      attach: { consumed: null },
      log,
    });
    expect(() => turn.spawn({ ...spawnOpts, cwd })).toThrow(/protocol 999/);
  });
});

describe('durable turn helpers', () => {
  it('tags a line with its offset and leaves empty objects alone', () => {
    expect(tagLine('{"a":1}', 9)).toBe(`{"${OFFSET_FIELD}":9,"a":1}`);
    expect(tagLine('{}', 9)).toBe('{}');
    expect(tagLine('nope', 9)).toBe('nope');
  });

  it('maps hook ids position by position and drops ones with no counterpart', () => {
    const oldH = { PreToolUse: [{ hookCallbackIds: ['hook_0', 'hook_1'] }] };
    const newH = { PreToolUse: [{ hookCallbackIds: ['hook_5'] }] };
    expect([...mapHookIds(oldH, newH)]).toEqual([['hook_0', 'hook_5']]);
  });

  it('keeps an install folder a live runner started from when pruning', () => {
    const base = mkdtempSync(join(tmpdir(), 'patch-prune-'));
    const versions = join(base, 'versions');
    for (const v of ['v1', 'v2', 'v3', 'v4']) {
      mkdirSync(join(versions, v, 'dist'), { recursive: true });
    }
    const turns = join(base, 'turns');
    mkdirSync(join(turns, 'c'), { recursive: true });
    writeFileSync(
      join(turns, 'c', 'runner.json'),
      JSON.stringify({ pid: process.pid, script: join(versions, 'v1', 'dist', 'turn-runner.js') }),
    );
    const inUse = versionDirsInUse(turns, versions);
    expect([...inUse]).toEqual([join(versions, 'v1')]);
    pruneOldVersions(versions, [join(versions, 'v4'), ...inUse]);
    expect(existsSync(join(versions, 'v1'))).toBe(true);
    expect(existsSync(join(versions, 'v4'))).toBe(true);
  });
});

describe('a runner slow to start', () => {
  /** The real runner, started only once `gate` exists: a machine too busy to run it yet. */
  function gatedRunner(cfg: DurableTurnConfig, gate: string): DurableTurnConfig {
    const wrapper = join(root, 'gated-runner.mjs');
    writeFileSync(
      wrapper,
      `import { existsSync } from 'node:fs';\nwhile (!existsSync(${JSON.stringify(gate)})) await new Promise((r) => setTimeout(r, 50));\nawait import(${JSON.stringify(pathToFileURL(resolve(here, '../src/bin/turn-runner.ts')).href)});\n`,
    );
    return { ...cfg, runner: { command: process.execPath, args: ['--import', tsx, wrapper] } };
  }

  it('is waited for, however long it takes, and runs the one agent', async () => {
    const { cfg, cwd } = fresh();
    const gate = join(root, 'gate');
    const turn = new ClaudeRunner({
      config: gatedRunner(cfg, gate),
      chatId: 'slow',
      localId: 'L',
      log,
    });
    const proc = turn.spawn({ ...spawnOpts, cwd });
    const errors: Error[] = [];
    proc.on('error', (e) => errors.push(e));
    const d = drive(proc);
    // Longer than any wait the host could set itself: it is waiting on the runner, not a clock.
    await sleep(11_000);
    writeFileSync(gate, '');
    d.send(initialize('r1'));
    d.send(prompt);
    await d.until(() => texts(d.lines).includes('a1'), 'a1');
    writeFileSync(join(cwd, 'go'), '');
    await d.until(() => d.lines.some((l) => l['type'] === 'result'), 'result');
    d.send({ type: 'control_request', request_id: 'x', request: { subtype: 'noop' } });
    await d.exited;
    turn.release();
    expect(errors).toEqual([]);
    expect(texts(d.lines)).toEqual(['a1', 'a2']);
  }, 30_000);

  it('stopped before it is reached, is ended and gone before the turn says so', async () => {
    const { cfg, cwd } = fresh();
    const turn = new ClaudeRunner({
      config: gatedRunner(cfg, join(root, 'never')),
      chatId: 'stuck',
      localId: 'L',
      log,
    });
    const proc = turn.spawn({ ...spawnOpts, cwd });
    const errors: Error[] = [];
    proc.on('error', (e) => errors.push(e));
    const pid = (await new Promise<number>((r) => {
      const look = (): void => {
        const found = runnerPidsFor(turn.dir);
        if (found.length > 0) r(found[0] as number);
        else setTimeout(look, 25);
      };
      look();
    })) as number;
    turn.release();
    await turn.untilGone();
    expect(errors).toEqual([]);
    expect(isAlive(pid)).toBe(false);
    expect(existsSync(turn.dir)).toBe(false);
  }, 15_000);

  it('ending a runner ends the agent it started', async () => {
    const { cfg, cwd } = fresh();
    const turn = new ClaudeRunner({ config: cfg, chatId: 'term', localId: 'L', log });
    const d = drive(turn.spawn({ ...spawnOpts, cwd }));
    d.send(initialize('r1'));
    d.send(prompt);
    await d.until(() => texts(d.lines).includes('a1'), 'a1');
    const info = JSON.parse(readFileSync(join(turn.dir, 'runner.json'), 'utf8')) as {
      pid: number;
      claudePid: number;
    };
    process.kill(info.pid, 'SIGTERM');
    await d.exited;
    await until(() => !isAlive(info.claudePid) && !isAlive(info.pid), 'runner and agent to go');
    turn.release();
  }, 20_000);
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Processes started with `dir` as an argument: the runner, before it has written anything. */
function runnerPidsFor(dir: string): number[] {
  return readdirSync('/proc')
    .filter((p) => /^\d+$/.test(p))
    .filter((p) => {
      try {
        return readFileSync(`/proc/${p}/cmdline`, 'utf8').split('\0').includes(dir);
      } catch {
        return false;
      }
    })
    .map(Number);
}
