// A message refused for a spent account, sent again on the next one, through the real agent programs: the agent
// answers it and reads it once (spec/12 § What a recovery leaves behind). The model servers are local and
// scripted, so nothing here costs money.

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveClaudeExecutable } from '../src/claudeExecutable.js';
import { Daemon } from '../src/chatRunner.js';
import { CodexBackend } from '../src/codexBackend.js';
import { CodexClient } from '../src/codexClient.js';
import { CodexSessions } from '../src/codexSessions.js';
import { resetDurableTurnsForTest } from '../src/durableTurn.js';
import { createMetaStore } from '../src/meta.js';
import { ModelEndpointRegistry } from '../src/modelEndpoints.js';
import type { SessionEvent } from '../src/providers/session.js';
import { createRealSdkBackend, type SdkRunOptions } from '../src/sdkBackend.js';
import {
  fakeAccountService,
  testAccountState,
  withAvailability,
} from '../src/testingAccountService.js';
import { endRunners } from './helpers/runners.js';
import { startFakeResponsesEndpoint } from './helpers/fakeResponsesEndpoint.js';

const here = dirname(fileURLToPath(import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  resetDurableTurnsForTest();
});

function tempDir(name: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), name)));
  cleanups.push(() =>
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }),
  );
  return dir;
}

/** The messages API: each conversation it was asked to carry on. Account a1 is spent once a message says `last`. */
async function startMessagesApi(last: string) {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
        res.writeHead(404).end('{}');
        return;
      }
      const body = JSON.parse(raw);
      const said = JSON.stringify(body.messages);
      if (req.headers['authorization'] === 'Bearer a1' && said.includes(last)) {
        res.writeHead(429, {
          'content-type': 'application/json',
          'x-should-retry': 'false',
          'anthropic-ratelimit-unified-status': 'rejected',
          'anthropic-ratelimit-unified-representative-claim': 'five_hour',
          'anthropic-ratelimit-unified-reset': String(Math.floor(Date.now() / 1000) + 3600),
        });
        res.end(
          JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'limit' } }),
        );
        return;
      }
      // Claude Code also asks for things of its own (a title), with no tools to work with.
      const n = body.tools?.length > 0 ? asked.push(said) : 0;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const say = (type: string, data: object) =>
        res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      say('message_start', {
        message: {
          id: `msg_${n}`,
          type: 'message',
          role: 'assistant',
          model: 'm',
          content: [],
          stop_reason: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      });
      say('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
      say('content_block_delta', { index: 0, delta: { type: 'text_delta', text: `REPLY-${n}` } });
      say('content_block_stop', { index: 0 });
      say('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } });
      say('message_stop', {});
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return { asked, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const times = (word: string, said: string | undefined): number =>
  (said ?? '').split(word).length - 1;

// The one a host's turns run. The SDK's own is not: too old to say when it begins and ends a message.
const installedClaude = resolveClaudeExecutable({
  home: homedir(),
  pathEnv: process.env['PATH'] ?? '',
  override: process.env['CLAUDE_CODE_PATH'],
});
const onClaude = describe.skipIf(installedClaude === undefined);

onClaude('a message a spent account refused, on real Claude Code', () => {
  function host(baseUrl: string) {
    const home = tempDir('patch-refused-');
    const folder = tempDir('patch-refused-f-');
    const real = createRealSdkBackend();
    const onApi = (o: SdkRunOptions): SdkRunOptions => ({
      ...o,
      oauthAccessToken: '',
      modelEndpoint: { baseUrl, key: o.accountId! },
    });
    const ranOn: Array<string | undefined> = [];
    const turnsDir = join(home, 'turns');
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: {
        run: (o) => real.run(onApi(o)),
        openChatSession: (o) => real.openChatSession(onApi(o)),
      },
      ...withAvailability(
        fakeAccountService({
          resolveCredential: async (_model, turn) => {
            ranOn.push(turn?.chosenAccountId);
            return { ok: true as const, accessToken: 'tok', accountId: turn?.chosenAccountId };
          },
          label: (id) => id,
          spent: (id) => ({ spent: id === 'a1' }),
        }),
        { state: testAccountState(['a1', 'a2'], { now: () => Date.now() }), now: () => Date.now() },
      ),
      durableTurns: {
        turnsDir,
        secret: Buffer.from('a test secret'),
        runner: {
          command: process.execPath,
          args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
        },
      },
      emit: () => undefined,
      logger: pino({ level: 'silent' }),
      now: () => Date.now(),
      generateChatId: () => 'chat-1',
    });
    cleanups.push(async () => {
      await daemon.sessionTurns.closeAll('shutdown');
      await endRunners(turnsDir);
    });
    const send = async (message: string, localId: string) => {
      const chatId =
        daemon.chatState.get('chat-1')?.chatId ?? (await daemon.spawner.spawn({ folder }));
      await daemon.intake.sendInput({ chatId, message, localId });
      await vi.waitFor(() => expect(daemon.sessionTurns.isWorking(chatId)).toBe(false), 30_000);
      expect(daemon.sessionTurns.owes(chatId)).toBe(false);
    };
    return { send, ranOn };
  }

  it('is answered on the next account, read once, and so is what follows', async () => {
    const api = await startMessagesApi('PLUM');
    const { send, ranOn } = host(api.baseUrl);
    await send('PEAR please', 'l1');
    await send('PLUM please', 'l2');
    expect(ranOn).toEqual(['a1', 'a2']);
    expect(['PEAR', 'REPLY-1', 'PLUM'].map((w) => times(w, api.asked[1]))).toEqual([1, 1, 1]);
    await send('FIG please', 'l3');
    expect(['PEAR', 'PLUM', 'REPLY-2', 'FIG'].map((w) => times(w, api.asked[2]))).toEqual([
      1, 1, 1, 1,
    ]);
  }, 90_000);

  it('is answered and read once when it was the first in the chat', async () => {
    const api = await startMessagesApi('PEAR');
    const { send, ranOn } = host(api.baseUrl);
    await send('PEAR please', 'l1');
    expect(ranOn).toEqual(['a1', 'a2']);
    expect(times('PEAR', api.asked[0])).toBe(1);
    await send('PLUM please', 'l2');
    expect(['PEAR', 'REPLY-1', 'PLUM'].map((w) => times(w, api.asked[1]))).toEqual([1, 1, 1]);
  }, 90_000);
});

const managedCodex = join(homedir(), '.patch/backends/codex/node_modules/.bin/codex');
const realCodex =
  process.env['PATCH_CODEX_EXECUTABLE'] ?? (existsSync(managedCodex) ? managedCodex : undefined);

describe.skipIf(realCodex === undefined)('a message refused, on real Codex', () => {
  async function chat(refuse: (n: number) => boolean) {
    const root = tempDir('patch-refused-cx-');
    const endpoint = await startFakeResponsesEndpoint({
      models: ['m'],
      reply: (_body, n) => (refuse(n) ? { refused: 429 } : { text: `REPLY-${n}` }),
    });
    cleanups.push(() => endpoint.close());
    const endpoints = new ModelEndpointRegistry(fetch, async () => 'sk-local-test');
    endpoints.apply([{ id: 'e', label: 'E', api: 'openai', baseUrl: endpoint.baseUrl }], {
      e: 'rev-1',
    });
    let home = '';
    const accounts: any = {
      endpointProcessClient: async (env: Record<string, string>, _r: unknown, config: string[]) => {
        const client = new CodexClient({
          home,
          executable: realCodex!,
          credentialStore: 'ephemeral',
          env,
          config,
        });
        await client.start();
        return client;
      },
      releaseClient: (c: CodexClient) => c.close(),
    };
    const backend = new CodexBackend(accounts, new CodexSessions(join(root, 'kept')), endpoints);
    let session: string | undefined;
    /** One process on `account`, given one message; how its turn ended. */
    const turn = async (account: string, text: string, uuid: string, leaveOut?: string[]) => {
      home = join(root, account);
      mkdirSync(home, { recursive: true });
      const provider = await backend.openChatSession({
        prompt: '',
        cwd: root,
        chatId: 'c1',
        model: 'openai/endpoint/e/m',
        permissionMode: 'bypassPermissions',
        oauthAccessToken: '',
        abortController: new AbortController(),
        ...(session !== undefined ? { resumeSessionId: session } : {}),
        ...(leaveOut !== undefined ? { leaveOut } : {}),
      });
      session = provider.sessionId ?? session;
      const ended = new Promise<SessionEvent['type']>((done) =>
        provider.onEvent((e) => {
          for (const env of e.type === 'output'
            ? (e.output as { envelopes: { sessionId?: string }[] }).envelopes
            : [])
            session = env.sessionId ?? session;
          if (e.type === 'idle' || e.type === 'failed') done(e.type);
        }),
      );
      provider.send({ localId: uuid, uuid, mode: 'normal', content: text });
      const how = await ended;
      provider.close();
      return how;
    };
    const last = () => JSON.stringify(endpoint.turns().at(-1)!.body!['input']);
    return { turn, last };
  }

  it('is read once on another account, with what came before, and the first can carry on', async () => {
    const { turn, last } = await chat((n) => n === 1);
    expect(await turn('a1', 'PEAR please', 'u1')).toBe('idle');
    expect(await turn('a1', 'PLUM please', 'u2')).toBe('failed');
    expect(await turn('a2', 'PLUM please', 'u3', ['u2'])).toBe('idle');
    expect(['PEAR', 'REPLY-0', 'PLUM'].map((w) => times(w, last()))).toEqual([1, 1, 1]);
    expect(await turn('a1', 'FIG please', 'u4')).toBe('idle');
    expect(['PEAR', 'PLUM', 'REPLY-2', 'FIG'].map((w) => times(w, last()))).toEqual([1, 1, 1, 1]);
  }, 90_000);

  it('is read once when it was the first in the chat', async () => {
    const { turn, last } = await chat((n) => n === 0);
    expect(await turn('a1', 'PEAR please', 'u1')).toBe('failed');
    expect(await turn('a2', 'PEAR please', 'u2', ['u1'])).toBe('idle');
    expect(times('PEAR', last())).toBe(1);
  }, 90_000);
});
