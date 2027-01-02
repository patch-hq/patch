// An ACP agent's session end to end (spec/02 § Provider adapters): the real adapter and runner driving a
// fake ACP agent built on the official ACP library, and a chat on an ACP model run through the host's chat core.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { AcpBackend, AcpLimitError, AcpSignedOutError } from '../src/acpBackend.js';
import { AcpRegistry } from '../src/acpRegistry.js';
import {
  detachDurableTurns,
  resetDurableTurnsForTest,
  retireTurn,
  type DurableTurnConfig,
} from '../src/durableTurn.js';
import { TurnFailedError } from '../src/providers/claude/limits.js';
import type { ProviderSession, SessionEvent } from '../src/providers/session.js';
import { messageUuid } from '../src/session/ledger.js';
import { type SdkEnvelope, type SdkRunOptions } from '../src/sdkBackend.js';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { fakeAgent } from './fixtures/acpFake.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { readFileSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const roots: DurableTurnConfig[] = [];
afterEach(() => {
  resetDurableTurnsForTest();
  for (const c of roots.splice(0)) retireTurn(join(c.turnsDir, 'c1'));
});

function setup(env: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'acp-session-'));
  const cwd = join(root, 'cwd');
  const state = join(root, 'agent-state');
  mkdirSync(cwd);
  mkdirSync(state);
  const agentLog = join(root, 'agent.log');
  const registry = new AcpRegistry({
    providerKey: async () => undefined,
    baseEnv: () => ({ ...process.env, FAKE_ACP_STATE: state, FAKE_ACP_LOG: agentLog, ...env }),
    scratchDir: join(root, 'scratch'),
    clientVersion: '1.0.0',
  });
  registry.setConfigured([fakeAgent()]);
  const backend = new AcpBackend(registry, '1.0.0');
  const config: DurableTurnConfig = {
    turnsDir: join(root, 'turns'),
    secret: Buffer.from('a test secret'),
    runner: {
      command: process.execPath,
      args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
    },
  };
  roots.push(config);
  const requests = (): Array<{ method: string; params: any }> =>
    readFileSync(agentLog, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  return { root, cwd, registry, backend, config, requests };
}

function opts(t: ReturnType<typeof setup>, over: Partial<SdkRunOptions> = {}): SdkRunOptions {
  return {
    prompt: '',
    cwd: t.cwd,
    chatId: 'c1',
    model: 'acp/fake/fake-pro',
    permissionMode: 'default',
    oauthAccessToken: '',
    abortController: new AbortController(),
    durableTurn: { config: t.config, chatId: 'c1', localId: 'L1', log },
    ...over,
  } as SdkRunOptions;
}

/** An open session and everything it has said. */
async function open(t: ReturnType<typeof setup>, over: Partial<SdkRunOptions> = {}) {
  const session = await t.backend.openChatSession(opts(t, over));
  const events: SessionEvent[] = [];
  session.onEvent((e) => events.push(e));
  return { session, events };
}

/** Send one message and wait for the agent to be idle again, or to fail. */
async function say(
  session: ProviderSession,
  events: SessionEvent[],
  text: string,
  localId = text,
): Promise<SdkEnvelope[]> {
  const from = events.length;
  session.send({ localId, uuid: messageUuid(localId), mode: 'normal', content: text });
  for (let i = 0; i < 600; i++) {
    const seen = events.slice(from);
    if (seen.some((e) => e.type === 'idle' || e.type === 'failed' || e.type === 'exited'))
      return seen.flatMap((e) =>
        e.type === 'output' ? (e.output as { envelopes: SdkEnvelope[] }).envelopes : [],
      );
    await sleep(25);
  }
  throw new Error(`no end to "${text}"`);
}

async function ended(events: SessionEvent[]) {
  for (let i = 0; i < 200 && !events.some((e) => e.type === 'exited'); i++) await sleep(25);
}

/** An agent that did not open is still on its way out: its folder cannot be removed until it has gone. */
const cleared = (t: ReturnType<typeof setup>) =>
  vi.waitUntil(() => !existsSync(join(t.config.turnsDir, 'c1')), 5000);

const said = (envs: SdkEnvelope[]) =>
  envs.filter((e) => e.type === 'assistant').map((e) => e.content);

describe('an ACP session', () => {
  it('runs a prompt: text, thought, a tool call asked through Patch, a plan, and the result', async () => {
    const t = setup();
    const asked: unknown[] = [];
    const { session, events } = await open(t, {
      model: 'acp/fake/fake-flash',
      mcpServer: { command: 'node', args: ['mcp.js'], env: { PATCH_CHAT_ID: 'c1' } },
      onPermissionRequest: async (req) => {
        asked.push(req);
        return { approve: true };
      },
    });
    const envs = await say(session, events, 'hello');
    expect(events.map((e) => e.type).slice(0, 3)).toEqual(['busy', 'started', 'output']);
    expect(envs[0]).toEqual({ type: 'system', sessionId: expect.stringMatching(/^acp-fake-r-/) });
    expect(session.sessionId).toMatch(/^acp-fake-r-/);
    expect(asked).toEqual([
      {
        tool: 'Fake ACP: List files',
        args: { command: 'ls' },
        description: 'List files',
        agentWords: true,
        family: 'command.run',
        callId: 'tool-1',
      },
    ]);
    expect(said(envs)).toEqual(['Hello there', 'done:yes:fake-flash:default']);
    expect(envs.find((e) => e.thinking)?.thinking).toBe('pondering');
    const tool = envs.find((e) => e.type === 'tool_use' && e.tool?.callId === 'tool-1');
    expect(tool?.nativeId).toBe('tool-1');
    expect(
      envs.find((e) => e.type === 'tool_result' && e.toolResult?.callId === 'tool-1')?.toolResult,
    ).toEqual({ name: 'List files', callId: 'tool-1', result: 'file.txt', isError: false });
    expect(envs.some((e) => e.tool?.name === 'TodoWrite')).toBe(true);
    expect(envs.filter((e) => e.type === 'assistant').every((e) => e.nativeId)).toBe(true);
    expect(envs.at(-1)).toEqual({ type: 'result', sessionId: session.sessionId });
    expect(events.slice(-2).map((e) => e.type)).toEqual(['completed', 'idle']);
    // The chat's model was chosen on the agent, and Patch's tools went with the session.
    const reqs = t.requests();
    expect(reqs.find((r) => r.method === 'session/set_model')?.params.modelId).toBe('fake-flash');
    expect(reqs.find((r) => r.method === 'session/new')?.params.mcpServers).toEqual([
      {
        name: 'patch',
        command: 'node',
        args: ['mcp.js'],
        env: [{ name: 'PATCH_CHAT_ID', value: 'c1' }],
      },
    ]);
  }, 30_000);

  it('answers permission itself under bypass, and puts the agent in its own matching mode', async () => {
    const t = setup();
    const { session, events } = await open(t, {
      permissionMode: 'bypassPermissions',
      onPermissionRequest: async () => {
        throw new Error('should not ask');
      },
    });
    const envs = await say(session, events, 'hello');
    expect(said(envs).at(-1)).toBe('done:yes:fake-pro:yolo');
  }, 30_000);

  it('passes a refusal back to the agent', async () => {
    const t = setup();
    const { session, events } = await open(t, {
      onPermissionRequest: async () => ({ approve: false }),
    });
    const envs = await say(session, events, 'hello');
    expect(said(envs).at(-1)).toBe('done:no:fake-pro:default');
    expect(envs.find((e) => e.toolResult?.callId === 'tool-1')?.toolResult?.isError).toBe(true);
  }, 30_000);

  it('keeps one agent for every prompt of the chat, so it remembers', async () => {
    const t = setup();
    const { session, events } = await open(t, {
      onPermissionRequest: async () => ({ approve: true }),
    });
    await say(session, events, 'hello');
    expect(said(await say(session, events, 'echo'))).toEqual(['heard:hello']);
    expect(t.requests().filter((r) => r.method === 'initialize')).toHaveLength(1);
  }, 30_000);

  it('applies a change of model or mode while it runs', async () => {
    const t = setup();
    const { session, events } = await open(t, {
      onPermissionRequest: async () => ({ approve: true }),
    });
    await session.settings({ model: 'acp/fake/fake-flash', permissionMode: 'acceptEdits' });
    // Its own auto-edit mode would ask Patch nothing, so it stays in the one that asks.
    expect(said(await say(session, events, 'hello')).at(-1)).toBe('done:yes:fake-flash:default');
    await expect(session.settings({ model: 'acp/other/x' })).rejects.toThrow(/cannot change to/);
    await expect(session.settings({ permissionMode: 'plan' })).rejects.toThrow(/no plan mode/);
  }, 30_000);

  it('keeps what the person allowed for the session itself, also across a host restart', async () => {
    const t = setup();
    let asked = 0;
    const onPermissionRequest = async () => {
      asked += 1;
      return { approve: true, sessionAllow: true };
    };
    const first = await open(t, { onPermissionRequest });
    // `yes` is the agent's allow-once option; `always` is its other one.
    expect(said(await say(first.session, first.events, 'hello')).at(-1)).toMatch(/^done:yes:/);
    first.session.markSettled();
    resetDurableTurnsForTest();
    const attach = { consumed: null };
    const durableTurn = { config: t.config, chatId: 'c1', localId: 'L1', log, attach };
    const second = await open(t, { onPermissionRequest, durableTurn });
    const again = await say(second.session, second.events, 'hello', 'again');
    expect(said(again).at(-1)).toMatch(/^done:yes:/);
    expect(asked).toBe(1);
  }, 30_000);

  it('continues its session in a new process with the agent’s own load, recording nothing twice', async () => {
    const t = setup();
    const first = await open(t, { onPermissionRequest: async () => ({ approve: true }) });
    await say(first.session, first.events, 'hello');
    const sessionId = first.session.sessionId!;
    first.session.close();
    await ended(first.events);
    const second = await open(t, { resumeSessionId: sessionId });
    expect(second.session.sessionId).toBe(sessionId);
    // The agent remembers; its replay of the conversation is not recorded again.
    expect(said(await say(second.session, second.events, 'echo'))).toEqual(['heard:hello']);
    expect(t.requests().filter((r) => r.method === 'session/load')).toHaveLength(1);
  }, 30_000);

  it('never runs in the mode that asks nothing when its chat asks', async () => {
    const t = setup({ FAKE_ACP_LOAD_SAYS_NO_MODES: '1' });
    const first = await open(t, { permissionMode: 'bypassPermissions' });
    expect(said(await say(first.session, first.events, 'hello')).at(-1)).toMatch(/:yolo$/);
    const sessionId = first.session.sessionId!;
    first.session.close();
    await ended(first.events);
    const onPermissionRequest = async () => ({ approve: true });
    const second = await open(t, { resumeSessionId: sessionId, onPermissionRequest });
    expect(said(await say(second.session, second.events, 'hello')).at(-1)).toMatch(/:default$/);
    second.session.close();
    await ended(second.events);

    t.registry.setConfigured([fakeAgent({ modes: { bypassPermissions: 'yolo' } })]);
    await expect(open(t)).rejects.toThrow(/runs only with bypass permissions/);
    await cleared(t);
  }, 30_000);

  it('cannot continue a session on an agent that cannot reopen one, and says so', async () => {
    const t = setup({ FAKE_ACP_NO_LOAD: '1' });
    const first = await open(t, { onPermissionRequest: async () => ({ approve: true }) });
    await say(first.session, first.events, 'hello');
    const sessionId = first.session.sessionId!;
    first.session.close();
    await ended(first.events);
    await expect(open(t, { resumeSessionId: sessionId })).rejects.toThrow(
      /cannot reopen a saved session/,
    );
    await cleared(t);
  }, 30_000);

  it('reports a quota refusal as a limit that is safe to run again, and a missing key as signed out', async () => {
    const t = setup();
    const { session, events } = await open(t);
    await say(session, events, 'limit');
    const failed = events.find((e) => e.type === 'failed');
    expect(failed).toBeDefined();
    const { error } = (failed as Extract<SessionEvent, { type: 'failed' }>).failure;
    expect(error).toBeInstanceOf(AcpLimitError);
    expect((error as AcpLimitError).retrySafe).toBe(true);
    expect((error as TurnFailedError).limit).toEqual({ kind: 'rate_limit', status: 'rejected' });
    expect(t.registry.accountState('fake')).toEqual({ state: 'limited' });

    const out = setup({ FAKE_ACP_NEED_KEY: '1' });
    const err = await out.backend.openChatSession(opts(out)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AcpSignedOutError);
    expect((err as Error).message).toBe(
      'Fake ACP is not signed in on this host. Add an API key for it under Settings → Providers, or sign in to it on this host from there.',
    );
    expect(out.registry.accountState('fake')).toEqual({ state: 'signed_out' });
  }, 30_000);

  it('says so when the agent cannot take an image', async () => {
    const t = setup();
    const { session, events } = await open(t);
    session.send({
      localId: 'i',
      uuid: messageUuid('i'),
      mode: 'normal',
      content: 'look',
      images: [{ mediaType: 'image/png', data: 'AA==' }],
    });
    for (let i = 0; i < 200 && !events.some((e) => e.type === 'failed'); i++) await sleep(25);
    const failed = events.find((e) => e.type === 'failed') as Extract<
      SessionEvent,
      { type: 'failed' }
    >;
    expect(failed.failure.error.message).toBe('Fake ACP does not accept images.');
  }, 30_000);

  it('refuses what ACP cannot do rather than pretending', async () => {
    const t = setup();
    await expect(open(t, { fork: { throughNativeId: null } })).rejects.toThrow(/cannot branch/);
    await expect(open(t, { resumeSessionId: 'codex-abc' })).rejects.toThrow(
      /Another provider's session/,
    );
    await expect(open(t, { permissionMode: 'plan' })).rejects.toThrow(/no plan mode/);
    await expect(open(t, { model: 'acp/nobody/x' })).rejects.toThrow(/No ACP agent "nobody"/);
    await expect(t.backend.openChatSession({ ...opts(t), durableTurn: undefined })).rejects.toThrow(
      /needs a durable runner/,
    );
  }, 30_000);
});

describe('a chat on an ACP model', () => {
  /** A host over what `t` holds: a second over the same is that host restarted. */
  function hostOver(t: ReturnType<typeof setup>, known: Set<string>) {
    const events: WireEvent[] = [];
    const metaStore = createMetaStore(join(t.root, 'patch-home'));
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore,
      durableTurns: t.config,
      sdkBackend: {
        run: () => {
          throw new Error('an ACP chat runs on its session');
        },
        openChatSession: async (o) => {
          const session = await t.backend.openChatSession(o);
          known.add(session.sessionId!);
          return session;
        },
      },
      sessionProbe: { hasSession: (o: { sessionId: string }) => known.has(o.sessionId) },
      sessionStoreRoot: join(t.root, 'projects'),
      ...withAvailability(fakeAccountService()),
      emit: (e) => events.push(e),
      logger: pino({ level: 'silent' }),
      now: () => 1_700_000_000_000,
      generateChatId: () => 'chat-1',
    });
    daemon.folderTrust.trust(t.cwd); // an ACP agent starts only in a trusted folder
    return { daemon, events, metaStore };
  }

  it('has an agent an older build left, which may have been told to stop asking, replaced at its next message', async () => {
    const t = setup();
    const known = new Set<string>();
    const before = hostOver(t, known);
    const chatId = await before.daemon.spawner.spawn({
      folder: t.cwd,
      model: 'acp/fake/fake-pro',
      permissionMode: 'acceptEdits',
    } as any);
    await before.daemon.intake.sendInput({ chatId, message: 'echo', localId: 'l1' });
    detachDurableTurns();
    resetDurableTurnsForTest();
    const turn = join(t.config.turnsDir, chatId, 'turn.json');
    const written = JSON.parse(readFileSync(turn, 'utf8'));
    writeFileSync(turn, JSON.stringify({ ...written, controlContract: 4 }));

    const { daemon } = hostOver(t, known);
    daemon.startup.hydrate();
    await daemon.intake.sendInput({ chatId, message: 'echo', localId: 'l2' });
    const methods = t.requests().map((r) => r.method);
    expect(methods.filter((m) => /initialize|session\/(new|load|prompt)/.test(m))).toEqual([
      'initialize',
      'session/new',
      'session/prompt',
      'initialize',
      'session/load',
      'session/prompt',
    ]);
    daemon.shutdown();
    await daemon.sessionTurns.closeAll('shutdown');
  }, 60_000);

  it('runs through the chat core: spawn, a turn, the record, and a second turn on the same session', async () => {
    const t = setup();
    const { daemon, events, metaStore } = hostOver(t, new Set());
    const chatId = await daemon.spawner.spawn({
      folder: t.cwd,
      model: 'acp/fake/fake-pro',
      permissionMode: 'bypassPermissions',
    } as any);
    await daemon.intake.sendInput({ chatId, message: 'hello', localId: 'l1' });
    const messages = () =>
      events.flatMap((e) =>
        e.type === 'chat.message' && e.chatId === chatId && e.role === 'assistant'
          ? [e.content]
          : [],
      );
    expect(messages()).toEqual(['Hello there', 'done:yes:fake-pro:yolo']);
    const session = metaStore.read(chatId)!.sessionId!;
    expect(session).toMatch(/^acp-fake-r-/);
    expect(events.some((e) => e.type === 'chat.tool_call' && (e as any).callId === 'tool-1')).toBe(
      true,
    );

    await daemon.intake.sendInput({ chatId, message: 'echo', localId: 'l2' });
    expect(messages().at(-1)).toBe('heard:hello');
    expect(metaStore.read(chatId)!.sessionId).toBe(session);
    // One agent served both turns.
    expect(t.requests().filter((r) => r.method === 'session/new')).toHaveLength(1);
    daemon.shutdown();
    await daemon.sessionTurns.closeAll('shutdown');
  }, 60_000);
});
