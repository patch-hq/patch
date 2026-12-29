// A chat's agent process under a real runner, driven through the real Agent SDK,
// with a scripted fake `claude` on the far side (fixtures/fake-claude-session.mjs).

import {
  statSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  detachDurableTurns,
  isAlive,
  resetDurableTurnsForTest,
  retireTurn,
  type DurableTurnConfig,
} from '../src/durableTurn.js';
import { ClaudeSession } from '../src/providers/claude/ClaudeSession.js';
import { ChatSession, type SessionObserver } from '../src/session/ChatSession.js';
import type { SessionSpec } from '../src/session/spec.js';
import { Ledger, messageUuid } from '../src/session/ledger.js';
import type { SdkRunOptions } from '../src/sdkBackend.js';

const here = dirname(fileURLToPath(import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const FAKE = resolve(here, 'fixtures/fake-claude-session.mjs');

let root: string;
let cwd: string;
let config: DurableTurnConfig;
let priorPath: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'patch-session-'));
  cwd = join(root, 'cwd');
  mkdirSync(cwd);
  config = {
    turnsDir: join(root, 'turns'),
    secret: Buffer.from('a test secret'),
    runner: {
      command: process.execPath,
      args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
    },
  };
  priorPath = process.env['CLAUDE_CODE_PATH'];
  process.env['CLAUDE_CODE_PATH'] = FAKE;
});

afterEach(() => {
  resetDurableTurnsForTest();
  retireTurn(join(config.turnsDir, 'chat1'));
  if (priorPath === undefined) delete process.env['CLAUDE_CODE_PATH'];
  else process.env['CLAUDE_CODE_PATH'] = priorPath;
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

async function until(pred: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 600; i++) {
    if (pred()) return;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function runOptions(attach?: {
  consumed: null | { offset: number; envelopes: number; settledOffset?: number };
}): SdkRunOptions {
  return {
    prompt: '',
    cwd,
    chatId: 'chat1',
    abortController: new AbortController(),
    oauthAccessToken: 'test-token',
    durableTurn: {
      config,
      chatId: 'chat1',
      localId: 'session',
      log,
      ...(attach ? { attach } : {}),
    },
  };
}

const release = (word: string): void => writeFileSync(join(cwd, `release-${word}`), '');
const received = (): Array<{ uuid: string; message: { content: unknown } }> =>
  existsSync(join(cwd, 'received.jsonl'))
    ? readFileSync(join(cwd, 'received.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l))
    : [];
const runnerPid = (): number =>
  (
    JSON.parse(readFileSync(join(config.turnsDir, 'chat1', 'runner.json'), 'utf8')) as {
      claudePid: number;
    }
  ).claudePid;

const spec: SessionSpec = {
  cwd: '/w',
  accountId: 'a',
  disabledTools: [],
  systemPrompt: undefined,
  resumeSessionId: undefined,
  fork: undefined,
  settingSources: undefined,
  effort: undefined,
  restricted: false,
  controlContract: 2,
};

function observer(into: {
  settles: number;
  texts: string[];
  failed: unknown[];
  cutOff: string[][];
}): SessionObserver {
  return {
    started: () => undefined,
    output: (o) => {
      for (const e of (o as { envelopes: { type: string; content?: string }[] }).envelopes)
        if (e.type === 'assistant' && e.content !== undefined) into.texts.push(e.content);
    },
    settle: () => {
      into.settles++;
    },
    died: () => true,
    failed: (f) => {
      into.failed.push(f);
      return false;
    },
    failureSettled: () => undefined,
    requiresAction: () => undefined,
    startFailed: (_es, err) => {
      throw err;
    },
  };
}

function chat(
  ledger: Ledger,
  seen: ReturnType<typeof newSeen>,
  attach?: Parameters<typeof runOptions>[0],
) {
  const session = new ChatSession({
    chatId: 'chat1',
    ledger,
    admit: () => Promise.resolve({ accountId: undefined }),
    start: async () => ({
      provider: await ClaudeSession.start(runOptions(attach)),
      spec,
      live: {},
    }),
    wantedSpec: () => spec,
    wantedLive: () => ({}),
    inLog: () => false,
    observer: observer(seen),
    now: () => Date.now(),
    keepWarm: () => true,
  });
  return session;
}
const newSeen = () => ({
  settles: 0,
  texts: [] as string[],
  failed: [] as unknown[],
  cutOff: [] as string[][],
});

describe('a turn the provider refuses for want of credit', () => {
  it('stays owed in the ledger, handed back to its owner, and is not cancelled', async () => {
    writeFileSync(join(cwd, 'credits-error'), '');
    const ledger = new Ledger(join(root, 'session.json'), 'b0', () => Date.now());
    const seen = newSeen();
    let admits = 0;
    const session = new ChatSession({
      chatId: 'chat1',
      ledger,
      // The first go starts the process; after the refusal the turn waits and starts nothing.
      admit: () => Promise.resolve(++admits === 1 ? { accountId: undefined } : undefined),
      start: async () => ({ provider: await ClaudeSession.start(runOptions()), spec, live: {} }),
      wantedSpec: () => spec,
      wantedLive: () => ({}),
      inLog: () => false,
      observer: {
        ...observer(seen),
        failed: (f) => {
          seen.failed.push(f);
          return true;
        },
      },
      now: () => Date.now(),
      keepWarm: () => true,
    });
    await session.send({ localId: 'a', content: 'Reply with just the word OK.' });
    await until(() => seen.failed.length === 1, 'the refusal');
    await until(() => admits >= 2, 'the turn asked to go again');
    await sleep(200);
    expect((seen.failed[0] as { error: Error }).error.message).toContain('requires usage credits');
    expect(ledger.in('cancelled')).toEqual([]);
    expect(ledger.in('accepted').map((e) => e.localId)).toEqual(['a']);
    expect(received()).toHaveLength(1);
  }, 30_000);
});

describe('the permission mode of a process that serves many turns', () => {
  async function turns(
    ...modes: NonNullable<SdkRunOptions['permissionMode']>[]
  ): Promise<ReturnType<typeof newSeen>> {
    const ledger = new Ledger(join(root, 'session.json'), 'b0', () => Date.now());
    const seen = newSeen();
    const wanted = (entry: { localId: string }) => ({ permissionMode: modes[+entry.localId]! });
    const session = new ChatSession({
      chatId: 'chat1',
      ledger,
      admit: () => Promise.resolve({ accountId: undefined }),
      start: async () => ({
        provider: await ClaudeSession.start({ ...runOptions(), permissionMode: modes[0]! }),
        spec,
        live: { permissionMode: modes[0]! },
      }),
      wantedSpec: () => spec,
      wantedLive: wanted,
      inLog: () => false,
      observer: observer(seen),
      now: () => Date.now(),
      keepWarm: () => true,
    });
    for (const i of modes.keys()) {
      release(`turn${i}`);
      await session.send({ localId: String(i), content: `turn${i} please` });
      await until(() => seen.settles + seen.failed.length === i + 1, `the end of turn ${i}`);
    }
    await session.close('shutdown');
    return seen;
  }

  it('runs a turn held to auto in a bypass chat, and the bypass turn after it', async () => {
    const seen = await turns('bypassPermissions', 'auto', 'bypassPermissions');
    expect(seen.failed).toEqual([]);
    expect(seen.texts).toEqual(['done turn0', 'done turn1', 'done turn2']);
  }, 30_000);

  it('still refuses a mode Claude Code swapped for another after the process was moved to it', async () => {
    writeFileSync(join(cwd, 'no-auto'), '');
    const seen = await turns('bypassPermissions', 'auto');
    expect((seen.failed[0] as { error: Error }).error.message).toBe(
      "Claude Code changed permission mode 'auto' to 'default'. Turn refused.",
    );
  }, 30_000);
});

describe('a chat session over a real runner', () => {
  it('runs three messages sent milliseconds apart in one process and settles once', async () => {
    const ledger = new Ledger(join(root, 'session.json'), 'b0', () => Date.now());
    const seen = newSeen();
    const session = chat(ledger, seen);
    await Promise.all([
      session.send({ localId: 'a', content: 'one please' }),
      session.send({ localId: 'b', content: 'two please' }),
      session.send({ localId: 'c', content: 'three please' }),
    ]);
    await until(() => received().length === 3, 'three messages at claude');
    const pid = runnerPid();
    expect(received().map((m) => m.uuid)).toEqual(['a', 'b', 'c'].map(messageUuid));
    release('one');
    release('two');
    release('three');
    await until(() => ledger.in('completed').length === 3, 'all three completed');
    await until(() => seen.settles === 1, 'one settle');
    expect(runnerPid()).toBe(pid);
    expect(session.state).toBe('idle');
    const dir = join(config.turnsDir, 'chat1');
    const consumed = JSON.parse(readFileSync(join(dir, 'consumed.json'), 'utf8')) as {
      settledOffset: number;
    };
    expect(consumed.settledOffset).toBe(statSync(join(dir, 'out.jsonl')).size);
    await session.close('shutdown');
    expect(session.state).toBe('closed');
  }, 30000);

  it('reattaches mid-turn after the host goes away, without repeating anything', async () => {
    const ledger = new Ledger(join(root, 'session.json'), 'b0', () => Date.now());
    const first = newSeen();
    const s1 = chat(ledger, first);
    await s1.send({ localId: 'a', content: 'alpha please' });
    await until(() => ledger.in('started').length === 1, 'alpha started');
    const pid = runnerPid();
    detachDurableTurns();
    resetDurableTurnsForTest();
    const consumed = JSON.parse(
      readFileSync(join(config.turnsDir, 'chat1', 'consumed.json'), 'utf8'),
    ) as { offset: number; envelopes: number };

    const second = newSeen();
    const s2 = new ChatSession({
      chatId: 'chat1',
      ledger: new Ledger(join(root, 'session.json'), 'b0', () => Date.now()),
      admit: () => Promise.resolve({ accountId: undefined }),
      start: async () => ({
        provider: await ClaudeSession.start(runOptions({ consumed })),
        spec,
        live: {},
      }),
      wantedSpec: () => spec,
      wantedLive: () => ({}),
      inLog: () => false,
      observer: observer(second),
      now: () => Date.now(),
      keepWarm: () => true,
    });
    await s2.resume({
      provider: await ClaudeSession.start(runOptions({ consumed })),
      spec,
      live: {},
    });
    expect(s2.state).toBe('busy');
    release('alpha');
    await until(() => second.settles === 1, 'settle after reattach');
    expect(runnerPid()).toBe(pid);
    expect(second.texts).toEqual(['done alpha']);
    expect(received()).toHaveLength(1);
    await s2.close('shutdown');
  }, 30000);

  it('keeps the MCP secrets file with its runner across a restart, and removes it on exit', async () => {
    const withSecret = (attach?: Parameters<typeof runOptions>[0]): SdkRunOptions => ({
      ...runOptions(attach),
      mcpServer: { command: 'node', args: ['tools.js'], env: {} },
      extraMcpServers: [{ name: 'mine', command: '/opt/m', args: [], env: { K: 'secret' } }],
    });
    const temps = (): string[] => readdirSync(tmpdir()).filter((n) => n.startsWith('patch-mcp-'));
    const before = temps();
    const file = join(config.turnsDir, 'chat1', 'mcp-servers.json');
    const open = (ledger: Ledger, seen: ReturnType<typeof newSeen>, at?: () => SdkRunOptions) =>
      new ChatSession({
        chatId: 'chat1',
        ledger,
        admit: () => Promise.resolve({ accountId: undefined }),
        start: async () => ({
          provider: await ClaudeSession.start(at ? at() : withSecret()),
          spec,
          live: {},
        }),
        wantedSpec: () => spec,
        wantedLive: () => ({}),
        inLog: () => false,
        observer: observer(seen),
        now: () => Date.now(),
        keepWarm: () => true,
      });

    const ledger = new Ledger(join(root, 'session.json'), 'b0', () => Date.now());
    await open(ledger, newSeen()).send({ localId: 'a', content: 'alpha please' });
    await until(() => ledger.in('started').length === 1, 'alpha started');
    expect(readFileSync(file, 'utf8')).toContain('secret');
    writeFileSync(join(cwd, 'exit-after-result'), '');
    detachDurableTurns();
    resetDurableTurnsForTest();
    const consumed = JSON.parse(
      readFileSync(join(config.turnsDir, 'chat1', 'consumed.json'), 'utf8'),
    ) as { offset: number; envelopes: number };

    const attached = (): SdkRunOptions => withSecret({ consumed });
    const s2 = open(
      new Ledger(join(root, 'session.json'), 'b0', () => Date.now()),
      newSeen(),
      attached,
    );
    await s2.resume({ provider: await ClaudeSession.start(attached()), spec, live: {} });
    release('alpha');
    await until(() => !existsSync(file), 'the file to go with the process');
    expect(temps()).toEqual(before);
  }, 30000);

  it('adopts a protocol-2 runner, which ends with its result, as an ordinary exit', async () => {
    const ledger = new Ledger(join(root, 'session.json'), 'b0', () => Date.now());
    const first = newSeen();
    const s1 = chat(ledger, first);
    await s1.send({ localId: 'a', content: 'alpha please' });
    await until(() => ledger.in('started').length === 1, 'alpha started');
    const infoPath = join(config.turnsDir, 'chat1', 'runner.json');
    const info = JSON.parse(readFileSync(infoPath, 'utf8')) as Record<string, unknown>;
    writeFileSync(infoPath, JSON.stringify({ ...info, protocol: 2 }));
    writeFileSync(join(cwd, 'exit-after-result'), '');
    detachDurableTurns();
    resetDurableTurnsForTest();
    const consumed = JSON.parse(
      readFileSync(join(config.turnsDir, 'chat1', 'consumed.json'), 'utf8'),
    ) as { offset: number; envelopes: number };

    const second = newSeen();
    const ledger2 = new Ledger(join(root, 'session.json'), 'b0', () => Date.now());
    const s2 = chat(ledger2, second, { consumed });
    await s2.resume({
      provider: await ClaudeSession.start(runOptions({ consumed })),
      spec,
      live: {},
    });
    release('alpha');
    await until(() => s2.state === 'closed', 'the protocol-2 process to exit');
    expect(second.texts).toEqual(['done alpha']);
    // The exit asks the owner to end an open turn; the ledger had begun nothing for it to cut.
    expect(ledger2.in('completed').map((e) => e.localId)).toEqual(['a']);
  }, 30000);

  it('after the process is killed, sends again what the provider holds no session for, under a new uuid, and what it had not started, under its own', async () => {
    const ledger = new Ledger(join(root, 'session.json'), 'b0', () => Date.now());
    const first = newSeen();
    const s1 = chat(ledger, first);
    await s1.send({ localId: 'a', content: 'alpha please' });
    await s1.send({ localId: 'b', content: 'beta please' });
    await until(
      () => ledger.in('started').length === 1 && received().length === 2,
      'alpha started, beta queued',
    );
    const info = JSON.parse(
      readFileSync(join(config.turnsDir, 'chat1', 'runner.json'), 'utf8'),
    ) as { pid: number; claudePid: number };
    detachDurableTurns();
    process.kill(-info.claudePid, 'SIGKILL');
    process.kill(info.pid, 'SIGKILL');
    resetDurableTurnsForTest();
    await until(() => !isAlive(info.pid), 'the killed runner to be gone');
    rmSync(join(cwd, 'received.jsonl'));

    const second = newSeen();
    const ledger2 = new Ledger(join(root, 'session.json'), 'b0', () => Date.now());
    const s2 = chat(ledger2, second);
    await s2.resume(undefined);
    // The spec names no session, so the provider holds nothing of alpha: both go again, in order.
    await until(() => received().length === 2, 'both at the new claude');
    expect(received().map((m) => m.uuid)).toEqual([
      ledger2.in('handed', 'started').find((e) => e.localId === 'a')!.uuid,
      messageUuid('b'),
    ]);
    expect(received()[0]!.uuid).not.toBe(messageUuid('a'));
    expect(runnerPid()).not.toBe(info.claudePid);
    release('alpha');
    release('beta');
    await until(() => second.settles === 1, 'settle');
    expect(ledger2.in('completed').map((e) => e.localId)).toEqual(['a', 'b']);
    await s2.close('shutdown');
  }, 30000);

  it('a process killed under a running host is replaced, and the turn it was in carries on instead of failing', async () => {
    const ledger = new Ledger(join(root, 'session.json'), 'b0', () => Date.now());
    const seen = newSeen();
    const s1 = chat(ledger, seen);
    await s1.send({ localId: 'a', content: 'alpha please' });
    await until(() => ledger.in('started').length === 1, 'alpha started');
    const info = JSON.parse(
      readFileSync(join(config.turnsDir, 'chat1', 'runner.json'), 'utf8'),
    ) as { pid: number; claudePid: number };
    process.kill(-info.claudePid, 'SIGKILL');
    // The session opens a new process and gives it the message again (no session was named), under a new uuid.
    await until(() => received().length === 2, 'alpha again');
    expect(received()[1]!.uuid).not.toBe(messageUuid('a'));
    expect(seen.failed).toEqual([]);
    release('alpha');
    await until(() => seen.settles === 1, 'settle');
    expect(ledger.in('completed').map((e) => e.localId)).toEqual(['a']);
    await s1.close('shutdown');
  }, 30000);

  it('send-now interrupts the running turn, runs first, and the interrupt is not reported as a failure', async () => {
    const ledger = new Ledger(join(root, 'session.json'), 'b0', () => Date.now());
    const seen = newSeen();
    const session = chat(ledger, seen);
    await session.send({ localId: 'a', content: 'slow please' });
    await until(() => ledger.in('started').length === 1, 'slow started');
    await session.send({ localId: 'b', content: 'urgent please' }, 'now');
    await until(() => ledger.in('started').some((e) => e.localId === 'b'), 'urgent started');
    release('urgent');
    await until(() => seen.settles === 1, 'settle');
    expect(seen.failed).toEqual([]);
    expect(seen.texts).toEqual(['done urgent']);
    expect(ledger.in('cancelled').map((e) => e.localId)).toEqual(['a']);
    await session.close('shutdown');
  }, 30000);

  it('stop withdraws what is queued, interrupts, and resolves once the agent is idle', async () => {
    const ledger = new Ledger(join(root, 'session.json'), 'b0', () => Date.now());
    const seen = newSeen();
    const session = chat(ledger, seen);
    await session.send({ localId: 'a', content: 'slow please' });
    await until(() => ledger.in('started').length === 1, 'slow started');
    await session.send({ localId: 'b', content: 'queued please' });
    await until(() => received().length === 2, 'both at claude');
    await session.stop();
    await until(() => seen.settles === 1, 'settle');
    expect(seen.failed).toEqual([]);
    expect(
      ledger
        .in('cancelled')
        .map((e) => e.localId)
        .sort(),
    ).toEqual(['a', 'b']);
    expect(seen.texts).toEqual([]);
    await session.close('shutdown');
  }, 30000);

  it('hands a message written but not yet delivered to the next process under the same uuid', async () => {
    const ledgerPath = join(root, 'session.json');
    const ledger = new Ledger(ledgerPath, 'b0', () => Date.now());
    ledger.accept({
      localId: 'late',
      uuid: messageUuid('late'),
      mode: 'normal',
      content: 'late please',
    });
    const seen = newSeen();
    const session = chat(new Ledger(ledgerPath, 'b0', () => Date.now()), seen);
    await session.deliverOwed();
    await until(() => received().length === 1, 'the owed message at claude');
    expect(received()[0]?.uuid).toBe(messageUuid('late'));
    release('late');
    await until(() => seen.settles === 1, 'settle');
    await session.close('shutdown');
  }, 30000);

  it('withdraws a queued message with cancel, and stop leaves nothing queued', async () => {
    const ledger = new Ledger(join(root, 'session.json'), 'b0', () => Date.now());
    const seen = newSeen();
    const session = chat(ledger, seen);
    await session.send({ localId: 'a', content: 'first please' });
    await until(() => ledger.in('started').length === 1, 'first started');
    await session.send({ localId: 'b', content: 'second please' });
    await session.send({ localId: 'c', content: 'third please' });
    await until(() => received().length === 3, 'all at claude');
    expect(await session.cancel('b')).toBe(true);
    expect(await session.cancel('a')).toBe(false);
    release('first');
    release('third');
    await until(() => seen.settles === 1, 'settle');
    expect(ledger.in('cancelled').map((e) => e.localId)).toEqual(['b']);
    expect(
      ledger
        .in('completed')
        .map((e) => e.localId)
        .sort(),
    ).toEqual(['a', 'c']);
    await session.close('shutdown');
  }, 30000);
});
