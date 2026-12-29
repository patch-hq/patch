// A Codex chat's app-server under a real runner, driven through the real
// ChatSession, with a scripted fake `codex app-server` on the far side
// (fixtures/fake-codex-session.mjs).

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CodexBackend } from '../src/codexBackend.js';
import { CodexClient, recoverCodexProcess, type CodexRunner } from '../src/codexClient.js';
import { CodexSessions } from '../src/codexSessions.js';
import { CodexTurnError } from '../src/codexTranslate.js';
import {
  detachDurableTurns,
  isAlive,
  resetDurableTurnsForTest,
  type DurableTurnConfig,
} from '../src/durableTurn.js';
import type { SdkRunOptions } from '../src/sdkBackend.js';
import { ChatSession, type SessionObserver } from '../src/session/ChatSession.js';
import { Ledger, messageUuid } from '../src/session/ledger.js';
import type { SessionSpec } from '../src/session/spec.js';

const here = dirname(fileURLToPath(import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const FAKE = resolve(here, 'fixtures/fake-codex-session.mjs');

let root: string;
let home: string;
let config: DurableTurnConfig;
let clients: CodexClient[];
let exhausted: string[];
let asked: number;
let launches: number;

beforeEach(() => {
  chmodSync(FAKE, 0o755);
  root = mkdtempSync(join(tmpdir(), 'patch-codex-session-'));
  home = join(root, 'home');
  mkdirSync(home);
  config = {
    turnsDir: join(root, 'turns'),
    secret: Buffer.from('a test secret'),
    runner: {
      command: process.execPath,
      args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
    },
  };
  clients = [];
  exhausted = [];
  asked = 0;
  launches = 0;
});

afterEach(async () => {
  const pids = runnerPids();
  resetDurableTurnsForTest();
  for (const pid of pids) process.kill(pid, 'SIGTERM');
  for (const pid of pids) await until(() => !isAlive(pid), `runner ${pid} to be gone`);
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

async function until(pred: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 600; i++) {
    if (pred()) return;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function runnerInfo(): { pid: number; claudePid: number } {
  return JSON.parse(readFileSync(join(config.turnsDir, 'chat1', 'runner.json'), 'utf8'));
}
const runnerPid = (): number => runnerInfo().pid;
const seenRunners = new Set<number>();
function runnerPids(): number[] {
  return [...seenRunners].filter((pid) => isAlive(pid));
}
const noteRunner = (): number => {
  const { pid } = runnerInfo();
  seenRunners.add(pid);
  return pid;
};

const release = (word: string): void => writeFileSync(join(home, `release-${word}`), '');
const received = (): Array<{ method: string; params: Record<string, any> }> =>
  existsSync(join(home, 'received.jsonl'))
    ? readFileSync(join(home, 'received.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l))
    : [];
const methods = (): string[] => received().map((r) => r.method);

const accounts: any = {
  chosen: (id: string) => id,
  processClient: async (_id: string, runner?: CodexRunner) => {
    const client = new CodexClient({
      home,
      executable: FAKE,
      credentialStore: 'existing',
      ...runner,
    });
    clients.push(client);
    await client.start();
    return client;
  },
  releaseClient: async (c: CodexClient) => c.close(),
  refused: (id: string) => exhausted.push(id),
  refresh: async () => undefined,
};
const backend = new CodexBackend(
  accounts,
  new CodexSessions(join(tmpdir(), 'patch-codex-history')),
);

function runOptions(attach?: {
  consumed: null | { offset: number; envelopes: number; settledOffset?: number };
}): SdkRunOptions {
  return {
    prompt: '',
    cwd: root,
    chatId: 'chat1',
    model: 'openai/gpt-5',
    permissionMode: 'default',
    abortController: new AbortController(),
    oauthAccessToken: '',
    accountId: 'a',
    durableTurn: {
      config,
      chatId: 'chat1',
      localId: `session-${attach ? launches : ++launches}`,
      accountId: 'a',
      log,
      ...(attach ? { attach } : {}),
    },
    onPermissionRequest: async () => {
      asked++;
      return new Promise(() => undefined);
    },
  };
}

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

const newSeen = () => ({
  settles: 0,
  texts: [] as string[],
  started: [] as string[],
  /** The runner each turn started under, read as it starts: a failed process's directory is gone by the time a test looks. */
  runners: [] as number[],
  failed: [] as Array<{ error: Error }>,
  cutOff: [] as string[][],
});

function observer(into: ReturnType<typeof newSeen>): SessionObserver {
  return {
    started: (e) => {
      into.started.push(e.localId);
      into.runners.push(noteRunner());
    },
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
  return new ChatSession({
    chatId: 'chat1',
    ledger,
    admit: () => Promise.resolve({ accountId: undefined }),
    start: async () => {
      const provider = await backend.openChatSession(runOptions(attach));
      noteRunner();
      return { provider, spec, live: {} };
    },
    wantedSpec: () => spec,
    wantedLive: () => ({}),
    inLog: () => false,
    observer: observer(seen),
    now: () => Date.now(),
    keepWarm: () => true,
  });
}

const ledgerAt = (): Ledger => new Ledger(join(root, 'session.json'), 'b0', () => Date.now());

describe('one prompt answered by Codex', () => {
  it('sends the answer schema with the turn and returns the last message in that shape', async () => {
    release('Name');
    const answerSchema = { type: 'object' };
    const { durableTurn: _none, ...options } = runOptions();
    const said = [];
    for await (const env of backend.run({ ...options, prompt: 'Name this chat', answerSchema }))
      said.push(env);
    expect(received()[0]).toMatchObject({
      method: 'turn/start',
      params: { outputSchema: answerSchema },
    });
    expect(said.at(-1)).toMatchObject({ type: 'result', structured: { answer: 'Photo triage' } });
  });
});

describe('a Codex chat session over a real runner', () => {
  it('runs three messages sent milliseconds apart in one turn of one process and settles once', async () => {
    const ledger = ledgerAt();
    const seen = newSeen();
    const session = chat(ledger, seen);
    await Promise.all([
      session.send({ localId: 'a', content: 'one please' }),
      session.send({ localId: 'b', content: 'two please' }),
      session.send({ localId: 'c', content: 'three please' }),
    ]);
    await until(() => methods().length === 3, 'three messages at app-server');
    const pid = runnerPid();
    expect(methods()).toEqual(['turn/start', 'turn/steer', 'turn/steer']);
    expect(received().map((r) => r.params['clientUserMessageId'])).toEqual(
      ['a', 'b', 'c'].map(messageUuid),
    );
    expect(received()[1]!.params['expectedTurnId']).toBe('t1');
    release('one');
    release('two');
    release('three');
    await until(() => ledger.in('completed').length === 3, 'all three completed');
    await until(() => seen.settles === 1, 'one settle');
    expect(runnerPid()).toBe(pid);
    expect(session.state).toBe('idle');
    expect(seen.texts).toEqual(['done one', 'done two', 'done three']);
    const dir = join(config.turnsDir, 'chat1');
    const consumed = JSON.parse(readFileSync(join(dir, 'consumed.json'), 'utf8')) as {
      settledOffset: number;
    };
    expect(consumed.settledOffset).toBe(statSync(join(dir, 'out.jsonl')).size);
    await session.close('shutdown');
    expect(session.state).toBe('closed');
    await until(() => !isAlive(pid), 'the runner to go with the session');
  }, 30000);

  it('steers a message into the running turn, which can no longer be withdrawn', async () => {
    const ledger = ledgerAt();
    const seen = newSeen();
    const session = chat(ledger, seen);
    await session.send({ localId: 'a', content: 'one please' });
    await until(() => ledger.in('started').length === 1, 'one started');
    await session.send({ localId: 'b', content: 'two please' });
    await until(() => ledger.in('started').length === 2, 'two taken into the turn');
    expect(methods()).toEqual(['turn/start', 'turn/steer']);
    expect(await session.cancel('b')).toBe(false);
    release('one');
    release('two');
    await until(() => seen.settles === 1, 'settle');
    await session.close('shutdown');
  }, 30000);

  it('holds an after-turn message in the ledger until the turn is over, then runs it as a turn of its own', async () => {
    const ledger = ledgerAt();
    const seen = newSeen();
    const session = chat(ledger, seen);
    await session.send({ localId: 'a', content: 'one please' });
    await until(() => ledger.in('started').length === 1, 'one started');
    await session.send({ localId: 'b', content: 'two please' }, 'afterTurn');
    await sleep(100);
    expect(methods()).toEqual(['turn/start']);
    expect(ledger.in('accepted').map((e) => e.localId)).toEqual(['b']);
    release('one');
    await until(() => methods().length === 2, 'two given to app-server');
    expect(methods()).toEqual(['turn/start', 'turn/start']);
    release('two');
    await until(() => seen.settles === 1, 'settle');
    expect(seen.texts).toEqual(['done one', 'done two']);
    await session.close('shutdown');
  }, 30000);

  it('withdraws a held message with cancel, and it never reaches app-server', async () => {
    const ledger = ledgerAt();
    const seen = newSeen();
    const session = chat(ledger, seen);
    await session.send({ localId: 'a', content: 'one please' });
    await until(() => ledger.in('started').length === 1, 'one started');
    await session.send({ localId: 'b', content: 'two please' }, 'afterTurn');
    expect(await session.cancel('b')).toBe(true);
    release('one');
    await until(() => seen.settles === 1, 'settle');
    expect(methods()).toEqual(['turn/start']);
    expect(ledger.in('cancelled').map((e) => e.localId)).toEqual(['b']);
    await session.close('shutdown');
  }, 30000);

  it('send-now interrupts the running turn, then starts the message in a turn of its own, and the interrupt is no failure', async () => {
    const ledger = ledgerAt();
    const seen = newSeen();
    const session = chat(ledger, seen);
    await session.send({ localId: 'a', content: 'slow please' });
    await until(() => ledger.in('started').length === 1, 'slow started');
    await session.send({ localId: 'b', content: 'urgent please' }, 'now');
    await until(() => ledger.in('started').some((e) => e.localId === 'b'), 'urgent started');
    expect(methods()).toEqual(['turn/start', 'turn/interrupt', 'turn/start']);
    release('urgent');
    await until(() => seen.settles === 1, 'settle');
    expect(seen.failed).toEqual([]);
    expect(seen.texts).toEqual(['done urgent']);
    expect(
      ledger
        .in('completed')
        .map((e) => e.localId)
        .sort(),
    ).toEqual(['a', 'b']);
    await session.close('shutdown');
  }, 30000);

  it('stop withdraws what is held, interrupts the turn, and nothing runs after', async () => {
    const ledger = ledgerAt();
    const seen = newSeen();
    const session = chat(ledger, seen);
    await session.send({ localId: 'a', content: 'slow please' });
    await until(() => ledger.in('started').length === 1, 'slow started');
    await session.send({ localId: 'b', content: 'queued please' }, 'afterTurn');
    const withdrawn = await session.stop();
    expect(withdrawn.map((e) => e.localId)).toEqual(['b']);
    await until(() => seen.settles === 1, 'settle');
    await sleep(100);
    expect(seen.failed).toEqual([]);
    expect(methods()).toEqual(['turn/start', 'turn/interrupt']);
    expect(ledger.in('cancelled').map((e) => e.localId)).toEqual(['b']);
    expect(seen.texts).toEqual([]);
    await session.close('shutdown');
  }, 30000);

  it('hands a message written but not yet delivered to the next process under the same uuid', async () => {
    const ledger = ledgerAt();
    ledger.accept({
      localId: 'late',
      uuid: messageUuid('late'),
      mode: 'normal',
      content: 'late please',
    });
    const seen = newSeen();
    const session = chat(ledgerAt(), seen);
    await session.deliverOwed();
    await until(() => methods().length === 1, 'the owed message at app-server');
    expect(received()[0]!.params['clientUserMessageId']).toBe(messageUuid('late'));
    release('late');
    await until(() => seen.settles === 1, 'settle');
    await session.close('shutdown');
  }, 30000);

  it('reattaches mid-turn after the host goes away, without repeating anything', async () => {
    const ledger = ledgerAt();
    const first = newSeen();
    const s1 = chat(ledger, first);
    await s1.send({ localId: 'a', content: 'one please' });
    await s1.send({ localId: 'b', content: 'two please' });
    await until(() => ledger.in('started').length === 2, 'both taken');
    expect([...recoverCodexProcess(join(config.turnsDir, 'chat1')).given]).toEqual([
      messageUuid('a'),
      messageUuid('b'),
    ]);
    const pid = runnerPid();
    detachDurableTurns();
    resetDurableTurnsForTest();
    const consumed = JSON.parse(
      readFileSync(join(config.turnsDir, 'chat1', 'consumed.json'), 'utf8'),
    ) as { offset: number; envelopes: number };

    const second = newSeen();
    const s2 = chat(ledgerAt(), second, { consumed });
    await s2.resume({
      provider: await backend.openChatSession(runOptions({ consumed })),
      spec,
      live: {},
    });
    expect(s2.state).toBe('busy');
    release('one');
    release('two');
    await until(() => second.settles === 1, 'settle after reattach');
    expect(runnerPid()).toBe(pid);
    expect(second.texts).toEqual(['done one', 'done two']);
    expect(methods()).toEqual(['turn/start', 'turn/steer']);
    await s2.close('shutdown');
  }, 30000);

  it('asks an unanswered approval again after each of two restarts, and the same app-server finishes the turn', async () => {
    const ledger = ledgerAt();
    const s1 = chat(ledger, newSeen());
    await s1.send({ localId: 'a', content: 'ask please' });
    await until(() => asked === 1, 'the approval to be asked');
    const pid = runnerPid();
    let current: ChatSession | undefined;
    for (const restart of [2, 3]) {
      detachDurableTurns();
      resetDurableTurnsForTest();
      const consumed = JSON.parse(
        readFileSync(join(config.turnsDir, 'chat1', 'consumed.json'), 'utf8'),
      ) as { offset: number; envelopes: number };
      const next = chat(ledgerAt(), newSeen(), { consumed });
      current = next;
      await next.resume({
        provider: await backend.openChatSession(runOptions({ consumed })),
        spec,
        live: {},
      });
      await until(() => asked === restart, `the approval to be asked again (${restart})`);
      expect(runnerPid()).toBe(pid);
    }
    expect(received()).toHaveLength(1);
    await current!.close('shutdown');
  }, 30000);

  it('after the process is killed, sends again what the provider never took, and does not report it cut off', async () => {
    const ledger = ledgerAt();
    const s1 = chat(ledger, newSeen());
    await s1.send({ localId: 'a', content: 'one please' });
    await until(() => ledger.in('started').length === 1, 'one started');
    await s1.send({ localId: 'b', content: 'two please' }, 'afterTurn');
    const info = runnerInfo();
    detachDurableTurns();
    process.kill(-info.claudePid, 'SIGKILL');
    process.kill(info.pid, 'SIGKILL');
    resetDurableTurnsForTest();
    await until(() => !isAlive(info.pid), 'the killed runner to be gone');
    rmSync(join(home, 'received.jsonl'));

    const second = newSeen();
    const ledger2 = ledgerAt();
    const s2 = chat(ledger2, second);
    await s2.resume(undefined);
    await until(() => methods().length >= 1, 'the first message at the new app-server');
    // This provider never named a session, so it holds nothing of "a": it is sent, once, under a new uuid.
    expect(JSON.stringify(received()[0]?.params)).toContain('one please');
    expect(received()[0]?.params['clientUserMessageId']).not.toBe(messageUuid('a'));
    expect(runnerPid()).not.toBe(info.pid);
    release('one');
    release('two');
    await until(() => second.settles >= 1, 'settle');
    expect(received().map((r) => r.params['clientUserMessageId'])).toContain(messageUuid('b'));
    expect(ledger2.in('completed').map((e) => e.localId)).toContain('b');
    await s2.close('shutdown');
  }, 30000);

  it('on an account out of credit, tells the chat which messages the turn had started, marks the account, and runs the next message on a new process', async () => {
    const ledger = ledgerAt();
    const seen = newSeen();
    const session = chat(ledger, seen);
    await session.send({ localId: 'a', content: 'limit please' });
    await until(() => seen.failed.length === 1, 'the failure');
    const first = seen.runners[0]!;
    const error = seen.failed[0]!.error as CodexTurnError;
    expect(error).toBeInstanceOf(CodexTurnError);
    expect(error.retrySafe).toBe(true);
    expect(exhausted).toEqual(['a']);
    await until(() => session.state === 'closed', 'the process to be closed');
    expect(ledger.in('cancelled').map((e) => e.localId)).toEqual(['a']);
    await until(() => !isAlive(first), 'its runner to go');

    await session.send({ localId: 'b', content: 'two please' });
    await until(() => ledger.in('started').some((e) => e.localId === 'b'), 'two started');
    expect(runnerPid()).not.toBe(first);
    release('two');
    await until(() => seen.settles === 1, 'settle');
    await session.close('shutdown');
  }, 30000);
});
