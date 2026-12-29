// A chat's ACP agent under a real runner: AcpSession and ChatSession over the fake ACP agent
// (fixtures/fake-acp-agent.mjs, built on the official ACP library's agent side). A `wait X` prompt
// finishes when `release-X` appears in the agent's state folder.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AcpBackend } from '../src/acpBackend.js';
import { AcpRegistry } from '../src/acpRegistry.js';
import {
  detachDurableTurns,
  resetDurableTurnsForTest,
  retireTurn,
  type DurableTurnConfig,
} from '../src/durableTurn.js';
import { ChatSession, type SessionObserver } from '../src/session/ChatSession.js';
import { Ledger, messageUuid } from '../src/session/ledger.js';
import type { SessionSpec } from '../src/session/spec.js';
import type { SdkRunOptions } from '../src/sdkBackend.js';
import { fakeAgent } from './fixtures/acpFake.js';

const here = dirname(fileURLToPath(import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

let root: string;
let cwd: string;
let state: string;
let agentLog: string;
let config: DurableTurnConfig;
let backend: AcpBackend;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'acp-session-'));
  cwd = join(root, 'cwd');
  state = join(root, 'agent-state');
  mkdirSync(cwd);
  mkdirSync(state);
  agentLog = join(root, 'agent.log');
  config = {
    turnsDir: join(root, 'turns'),
    secret: Buffer.from('a test secret'),
    runner: {
      command: process.execPath,
      args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
    },
  };
  const registry = new AcpRegistry({
    providerKey: async () => undefined,
    baseEnv: () => ({ ...process.env, FAKE_ACP_STATE: state, FAKE_ACP_LOG: agentLog }),
    scratchDir: join(root, 'scratch'),
    clientVersion: '1.0.0',
  });
  registry.setConfigured([fakeAgent()]);
  backend = new AcpBackend(registry, '1.0.0');
});

afterEach(() => {
  resetDurableTurnsForTest();
  retireTurn(join(config.turnsDir, 'chat1'));
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

async function until(pred: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 600; i++) {
    if (pred()) return;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function runOptions(attach?: { consumed: unknown }): SdkRunOptions {
  return {
    prompt: '',
    cwd,
    chatId: 'chat1',
    model: 'acp/fake/fake-pro',
    permissionMode: 'bypassPermissions',
    abortController: new AbortController(),
    oauthAccessToken: '',
    durableTurn: {
      config,
      chatId: 'chat1',
      localId: 'session',
      log,
      ...(attach ? { attach: attach as never } : {}),
    },
  };
}

const release = (word: string): void => writeFileSync(join(state, `release-${word}`), '');
const requests = (): Array<{ method: string; params: any }> =>
  existsSync(agentLog)
    ? readFileSync(agentLog, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const prompts = (): string[] =>
  requests()
    .filter((r) => r.method === 'session/prompt')
    .map((r) => r.params.prompt[0].text);
const agentPid = (): number =>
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
  agent: 'fake',
  restricted: false,
  controlContract: 2,
};

function newSeen() {
  return {
    settles: 0,
    texts: [] as string[],
    deltas: [] as string[],
    failed: [] as unknown[],
    cutOff: [] as string[][],
    started: [] as string[],
  };
}

function observer(into: ReturnType<typeof newSeen>): SessionObserver {
  return {
    started: (e) => {
      into.started.push(e.localId);
    },
    output: (o) => {
      for (const e of (o as { envelopes: { type: string; content?: string }[] }).envelopes) {
        if (e.type === 'assistant' && e.content !== undefined) into.texts.push(e.content);
        if (e.type === 'assistant_delta' && e.content !== undefined) into.deltas.push(e.content);
      }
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

function chat(ledger: Ledger, seen: ReturnType<typeof newSeen>, attach?: { consumed: unknown }) {
  return new ChatSession({
    chatId: 'chat1',
    ledger,
    admit: () => Promise.resolve({ accountId: undefined }),
    start: async () => ({
      provider: await backend.openChatSession(runOptions(attach)),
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
}

const ledgerAt = (): Ledger => new Ledger(join(root, 'session.json'), 'b0', () => Date.now());

describe('a chat session over a real runner and an ACP agent', () => {
  it('does not start in an untrusted folder, and says why', async () => {
    await expect(
      backend.openChatSession({ ...runOptions(), settingSources: ['user'] }),
    ).rejects.toThrow('not a trusted folder');
  });

  it('holds a burst of three and sends them one prompt after another, in one process, settling once', async () => {
    const ledger = ledgerAt();
    const seen = newSeen();
    const session = chat(ledger, seen);
    await Promise.all([
      session.send({ localId: 'a', content: 'wait one' }),
      session.send({ localId: 'b', content: 'wait two' }),
      session.send({ localId: 'c', content: 'wait three' }),
    ]);
    await until(() => prompts().length === 1, 'the first prompt');
    const pid = agentPid();
    // ACP takes nothing mid-work: the other two wait in the ledger, not at the agent.
    expect(ledger.in('accepted').map((e) => e.localId)).toEqual(['b', 'c']);
    release('one');
    await until(() => prompts().length === 2, 'the second prompt');
    expect(ledger.in('accepted').map((e) => e.localId)).toEqual(['c']);
    release('two');
    await until(() => prompts().length === 3, 'the third prompt');
    release('three');
    await until(() => seen.settles === 1, 'one settle');
    expect(prompts()).toEqual(['wait one', 'wait two', 'wait three']);
    expect(ledger.in('completed').map((e) => e.localId)).toEqual(['a', 'b', 'c']);
    expect(seen.texts).toEqual([
      'waiting:onedone:one',
      'waiting:twodone:two',
      'waiting:threedone:three',
    ]);
    expect(agentPid()).toBe(pid);
    expect(requests().filter((r) => r.method === 'initialize')).toHaveLength(1);
    expect(requests().filter((r) => r.method === 'session/new')).toHaveLength(1);
    await session.close('shutdown');
    expect(session.state).toBe('closed');
  }, 30_000);

  it('holds an after-turn message until the running prompt has returned', async () => {
    const ledger = ledgerAt();
    const seen = newSeen();
    const session = chat(ledger, seen);
    await session.send({ localId: 'a', content: 'wait one' });
    await until(() => prompts().length === 1, 'the first prompt');
    await session.send({ localId: 'b', content: 'wait two' }, 'afterTurn');
    expect(prompts()).toEqual(['wait one']);
    release('one');
    await until(() => prompts().length === 2, 'the after-turn prompt');
    release('two');
    await until(() => seen.settles === 1, 'settle');
    expect(ledger.in('completed').map((e) => e.localId)).toEqual(['a', 'b']);
    await session.close('shutdown');
  }, 30_000);

  it('stop cancels the running prompt and drops everything held, so nothing runs after', async () => {
    const ledger = ledgerAt();
    const seen = newSeen();
    const session = chat(ledger, seen);
    await Promise.all([
      session.send({ localId: 'a', content: 'wait one' }),
      session.send({ localId: 'b', content: 'wait two' }),
      session.send({ localId: 'c', content: 'wait three' }),
    ]);
    await until(() => prompts().length === 1, 'the first prompt');
    const withdrawn = await session.stop();
    expect(withdrawn.map((e) => e.localId)).toEqual(['b', 'c']);
    expect(requests().some((r) => r.method === 'session/cancel')).toBe(true);
    await until(() => seen.settles === 1, 'settle');
    expect(prompts()).toEqual(['wait one']);
    expect(ledger.in('cancelled').map((e) => e.localId)).toEqual(['b', 'c']);
    expect(ledger.in('completed').map((e) => e.localId)).toEqual(['a']);
    expect(seen.failed).toEqual([]);
    expect(session.state).toBe('idle');
    await session.close('shutdown');
  }, 30_000);

  it('cancels a message that is held', async () => {
    const ledger = ledgerAt();
    const seen = newSeen();
    const session = chat(ledger, seen);
    await Promise.all([
      session.send({ localId: 'a', content: 'wait one' }),
      session.send({ localId: 'b', content: 'wait two' }),
    ]);
    await until(() => prompts().length === 1, 'the first prompt');
    expect(await session.cancel('b')).toBe(true);
    release('one');
    await until(() => seen.settles === 1, 'settle');
    expect(prompts()).toEqual(['wait one']);
    expect(ledger.in('cancelled').map((e) => e.localId)).toEqual(['b']);
    await session.close('shutdown');
  }, 30_000);

  it('send-now cancels the running prompt and runs next, without reporting the cancel as a failure', async () => {
    const ledger = ledgerAt();
    const seen = newSeen();
    const session = chat(ledger, seen);
    await session.send({ localId: 'a', content: 'wait one' });
    await until(() => prompts().length === 1, 'the first prompt');
    await session.send({ localId: 'b', content: 'wait two' }, 'now');
    await until(() => prompts().length === 2, 'the send-now prompt');
    const methods = requests().map((r) => r.method);
    expect(methods.indexOf('session/cancel')).toBeLessThan(methods.lastIndexOf('session/prompt'));
    release('two');
    await until(() => seen.settles === 1, 'settle');
    expect(seen.failed).toEqual([]);
    expect(ledger.in('completed').map((e) => e.localId)).toEqual(['a', 'b']);
    expect(seen.texts).toEqual(['waiting:one', 'waiting:twodone:two']);
    await session.close('shutdown');
  }, 30_000);

  it('reattaches after the host goes away: the held message goes on after the running prompt, nothing repeats', async () => {
    const ledger = ledgerAt();
    const first = newSeen();
    const s1 = chat(ledger, first);
    await Promise.all([
      s1.send({ localId: 'a', content: 'wait one' }),
      s1.send({ localId: 'b', content: 'wait two' }),
    ]);
    await until(() => ledger.in('started').length === 1, 'the first prompt started');
    await until(() => first.deltas.includes('waiting:one'), 'its first words handled');
    const pid = agentPid();
    detachDurableTurns();
    resetDurableTurnsForTest();
    const consumed = JSON.parse(
      readFileSync(join(config.turnsDir, 'chat1', 'consumed.json'), 'utf8'),
    ) as unknown;

    const second = newSeen();
    const ledger2 = ledgerAt();
    const s2 = chat(ledger2, second, { consumed });
    await s2.resume({
      provider: await backend.openChatSession(runOptions({ consumed })),
      spec,
      live: {},
    });
    expect(s2.state).toBe('busy');
    release('one');
    await until(() => prompts().length === 2, 'the held prompt after reattach');
    release('two');
    await until(() => second.settles === 1, 'settle after reattach');
    expect(agentPid()).toBe(pid);
    expect(prompts()).toEqual(['wait one', 'wait two']);
    // What the first host handled ('waiting:one') is not handled again.
    expect(second.deltas).toEqual(['done:one', 'waiting:two', 'done:two']);
    expect(second.texts).toEqual(['done:one', 'waiting:twodone:two']);
    expect(ledger2.in('completed').map((e) => e.localId)).toEqual(['a', 'b']);
    expect(requests().filter((r) => r.method === 'initialize')).toHaveLength(1);
    await s2.close('shutdown');
  }, 30_000);

  it('takes over a prompt the agent finished while no host was attached', async () => {
    const ledger = ledgerAt();
    const first = newSeen();
    const s1 = chat(ledger, first);
    await s1.send({ localId: 'a', content: 'wait one' });
    await until(() => first.deltas.includes('waiting:one'), 'its first words handled');
    detachDurableTurns();
    resetDurableTurnsForTest();
    const consumed = JSON.parse(
      readFileSync(join(config.turnsDir, 'chat1', 'consumed.json'), 'utf8'),
    ) as unknown;
    release('one');
    const dir = join(config.turnsDir, 'chat1');
    await until(() => readFileSync(join(dir, 'out.jsonl'), 'utf8').includes('end_turn'), 'its end');

    const second = newSeen();
    const s2 = chat(ledgerAt(), second, { consumed });
    await s2.resume({
      provider: await backend.openChatSession(runOptions({ consumed })),
      spec,
      live: {},
    });
    await until(() => second.settles === 1, 'settle');
    expect(second.deltas).toEqual(['done:one']);
    await s2.close('shutdown');
  }, 30_000);

  it('carries on a prompt cut off by the agent dying, on a new process, without reporting a failure', async () => {
    const ledger = ledgerAt();
    const seen = newSeen();
    const session = chat(ledger, seen);
    await session.send({ localId: 'a', content: 'crash' });
    await until(() => seen.settles >= 1, 'settle');
    expect(seen.failed).toEqual([]);
    expect(requests().filter((r) => r.method === 'session/new')).toHaveLength(2);
    expect(ledger.in('completed').map((e) => e.localId)).toContain('a');
    await session.close('shutdown');
  }, 30_000);

  it('reports a limit the agent refuses a prompt with, closes the process and keeps what was held', async () => {
    const ledger = ledgerAt();
    const seen = newSeen();
    const session = chat(ledger, seen);
    await session.send({ localId: 'a', content: 'limit' });
    await until(() => seen.failed.length === 1, 'the failure');
    expect((seen.failed[0] as { error: Error }).error.message).toMatch(/quota/);
    await until(() => session.state === 'closed', 'the process to close');
    expect(ledger.in('accepted')).toEqual([]);
  }, 30_000);
});

describe('what a process is started with', () => {
  it('records the uuid it sent a prompt under, for a host that takes over', async () => {
    const ledger = ledgerAt();
    const session = chat(ledger, newSeen());
    await session.send({ localId: 'a', content: 'wait one' });
    await until(() => prompts().length === 1, 'the prompt');
    const sent = readFileSync(join(config.turnsDir, 'chat1', 'in.jsonl'), 'utf8');
    expect(sent).toContain(messageUuid('a'));
    await session.close('shutdown');
  }, 30_000);
});
