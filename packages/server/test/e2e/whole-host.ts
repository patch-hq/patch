// The real server and the host's own `main()`, for what only the whole host does: agents call its control
// socket as their tools do, and a person answers on an app's own connection. Only the AI is a mock.
// `harness.ts` boots a `Daemon` with its frames routed by hand, for tests of turns and messages.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import {
  generateUserKeypair,
  mintDaemonKey,
  mintSurfaceCredential,
  type SurfaceKind,
} from '@patch/auth';
import type { ChatPermissionRequestEvent, WireEvent } from '@patch/wire';
import type { AccessCard, Level } from '@patch/wire/access';
import { WireTestClient } from '@patch/wire/test-client';
import { chatToken } from '../../../host/src/control/caller.js';
import { main } from '../../../host/src/index.js';
import { chatTokenSecret } from '../../../host/src/localKey.js';
import { writeDaemonKey } from '../../../host/src/registration.js';
import type { MainTestHooks } from '../../../host/src/testing.js';
import { buildAll } from '../../src/app.js';
import { Registry } from '../../src/registry.js';
import { record, until } from './harness.js';

type RunningHost = Parameters<NonNullable<MainTestHooks['onReady']>>[0];
export type Decision = 'approve' | 'deny';
/** What a person typed with a Deny, or the level they chose with an Allow. */
export interface Said {
  level?: Level;
  reason?: string;
}
export interface Answer {
  status: number;
  body: Record<string, unknown>;
}
/** A request for agent access as the app was sent it. */
export type Card = ChatPermissionRequestEvent & {
  request: ChatPermissionRequestEvent['request'] & { access: AccessCard };
};

export const HOST = 'host-1';
const MODEL = 'claude-opus-5';

const isCard = (e: WireEvent): e is Card =>
  e.type === 'chat.permission_request' && e.request.access !== undefined;

export interface WholeOptions {
  /** How long the mock AI keeps a turn running. */
  turnDelayMs?: number;
}

export async function startWhole(opts: WholeOptions = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pw-')));
  const dir = (name: string): string => {
    const path = join(root, name);
    mkdirSync(path);
    return path;
  };
  const dataDir = dir('data');
  const home = dir('home');
  const downloads = dir('downloads');
  const folder = dir('project');
  const socketPath = join(home, 'host.sock');

  const user = generateUserKeypair();
  const registry = Registry.load(dataDir);
  registry.bootstrapAccount({ keypair: user });
  /** The credential of a computer added to the account. */
  const addComputer = (hostId: string): Promise<string> => {
    const issuedAt = Math.floor(Date.now() / 1000);
    registry.setDaemonKey({ hostId, publicKey: user.publicKey, issuedAt });
    return mintDaemonKey({ userPrivateKey: user.privateKey, hostId, label: hostId });
  };
  writeDaemonKey(home, await addComputer(HOST));
  // The mock speech engine is one only the host's own state can name.
  writeFileSync(join(home, 'host.json'), JSON.stringify({ speechBackend: 'mock' }));

  vi.stubEnv('PATCH_DOWNLOADS_DIR', downloads);
  const serve = async (port: number) => {
    const server = await buildAll({ registry, logger: false, hostAway: { graceMs: 0 } });
    await server.app.listen({ port, host: '127.0.0.1' });
    return server;
  };
  let built = await serve(0);
  const { port } = built.app.server.address() as AddressInfo;
  const at = `127.0.0.1:${port}`;

  for (const [name, value] of Object.entries({
    PATCH_HOME: home,
    PATCH_HOST_SOCKET: socketPath,
    PATCH_DAEMON_HEALTHZ_PORT: undefined,
    PATCH_SERVER_WS_URL: `ws://${at}/ws`,
    PATCH_SERVER_URL: `http://${at}`,
    SDK_BACKEND: 'mock',
    PATCH_MOCK_TURN_DELAY_MS: String(opts.turnDelayMs ?? 0),
    PATCH_CLAUDE_PROJECTS_ROOT: join(home, 'claude-projects'),
    KOKORO_BACKEND: 'mock',
    VAD_BACKEND: 'mock',
    // Nothing of the person running the tests is read or written.
    CLAUDE_OAUTH_NO_KEYCHAIN: '1',
    CLAUDE_CREDENTIALS_PATH: join(home, 'no-credentials.json'),
    CLAUDE_CONFIG_PATH: join(home, 'claude-config.json'),
    CLAUDE_CODE_OAUTH_TOKEN: undefined,
  })) {
    vi.stubEnv(name, value);
  }
  // A host that has shut down exits the process, which here is the test's own.
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  process.setMaxListeners(0);
  const cwd = process.cwd();
  process.chdir(folder);

  const boot = async (): Promise<RunningHost> => {
    // The last frame of a host's greeting: from here on it takes requests for the server.
    const greeted = new Promise<void>((resolve) => {
      const off = built.hostLink.onEvent((event) => {
        if (event.type !== 'folders.list') return;
        off();
        resolve();
      });
    });
    const running = await new Promise<RunningHost>((onReady, reject) => {
      main({
        onReady,
        readShellPath: async () => '/usr/bin:/bin',
        installClaudeCode: async () => ({ ok: false, output: 'not in a test' }),
        voiceCatalogFetch: async () => new Response('no network in tests', { status: 503 }),
        logStream: { write: () => undefined },
      }).catch(reject);
    });
    await greeted;
    return running;
  };
  let host = await boot();

  /** One signed-in device: its connection, what it was sent, and its requests. */
  const signIn = async (surfaceKind: SurfaceKind, surfaceId: string) => {
    const issuedAt = Math.floor(Date.now() / 1000);
    registry.upsertSurface({ surfaceId, surfaceKind, label: surfaceId, issuedAt });
    const auth = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId,
      surfaceKind,
      label: surfaceId,
    });
    const client = new WireTestClient({
      url: `ws://${at}/ws`,
      clientType: surfaceKind === 'web' ? 'surface-web' : 'surface-cli',
      auth,
    });
    const seen = record(client, [
      'auth.ok',
      'chat.permission_request',
      'chat.permission_response',
      'chat.message',
      'chat.error',
    ]);
    await client.connect();
    await until(() => seen.some((e) => e.type === 'auth.ok'), 5000, `${surfaceId} signed in`);
    return {
      client,
      seen,
      rest: async (method: string, path: string, body?: unknown): Promise<Answer> => {
        const res = await fetch(`http://${at}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${auth}`,
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: res.status, body: (await res.json()) as Answer['body'] };
      },
      answer: (card: Card, decision: Decision, said: Said = {}): void =>
        client.send({
          type: 'chat.permission_response',
          chatId: card.chatId,
          requestId: card.requestId,
          approve: decision === 'approve',
          decision,
          ...said,
        }),
    };
  };
  const web = await signIn('web', 'web-1');

  /** A host sends the cards it has open each time it connects: one id is one card. */
  const cards = (): Card[] => [
    ...new Map(web.seen.filter(isCard).map((c) => [c.requestId, c])).values(),
  ];
  let taken = 0;
  const card = async (): Promise<Card> => {
    const mine = taken++;
    await until(() => cards().length > mine, 5000, `card ${mine + 1} is shown`);
    return cards()[mine]!;
  };
  const app = {
    ...web,
    /** Every card shown so far. */
    cards,
    /** The next card the app is shown. */
    card,
    /** The next card, answered. */
    answers: async (decision: Decision, said?: Said): Promise<Card> => {
      const next = await card();
      web.answer(next, decision, said);
      return next;
    },
    settings: async (changes: Record<string, unknown>): Promise<void> => {
      const { status, body } = await web.rest('PATCH', '/api/settings', changes);
      if (status !== 200) throw new Error(`settings: ${JSON.stringify(body)}`);
    },
    /** A chat the person starts, and has open. */
    chat: async (name: string): Promise<string> => {
      const made = await web.rest('POST', '/api/chats', {
        hostId: HOST,
        folder,
        model: MODEL,
        name,
      });
      const { chatId } = made.body;
      if (typeof chatId !== 'string') throw new Error(JSON.stringify(made));
      await until(() => host.daemon.chatState.get(chatId) !== undefined, 5000, `${name} started`);
      web.client.send({ type: 'chat.focus_change', chatId });
      return chatId;
    },
  };

  /** One call to the host's control socket as `chatId`'s agent. `leave`: the agent goes before the answer. */
  const call = (chatId: string, path: string, body: unknown = {}) => {
    const req = request({
      socketPath,
      path,
      method: 'POST',
      headers: {
        authorization: `Bearer ${chatToken(chatTokenSecret(home), chatId)}`,
        'content-type': 'application/json',
      },
    });
    const answer = new Promise<Answer>((resolve, reject) => {
      req.on('error', reject);
      req.on('response', (res) => {
        let text = '';
        res.on('data', (c: Buffer) => (text += c.toString()));
        res.on('end', () =>
          resolve({
            status: res.statusCode!,
            body: (text === '' ? {} : JSON.parse(text)) as Answer['body'],
          }),
        );
      });
    });
    // A test that fails first leaves nobody waiting for this one.
    answer.catch(() => undefined);
    req.end(JSON.stringify(body));
    return {
      answer,
      leave: async (): Promise<void> => {
        req.destroy();
        await answer.catch(() => undefined);
      },
    };
  };

  return {
    app,
    call,
    /** One request to the server from `chatId`'s agent, as the `patch` command sends it. */
    server: (chatId: string, method: string, path: string, body?: unknown) =>
      call(chatId, '/server-api', { method, path, ...(body === undefined ? {} : { body }) }),
    signIn,
    addComputer,
    folder,
    downloads,
    home,
    registry,
    httpUrl: `http://${at}`,
    wsUrl: `ws://${at}/ws`,
    host: () => host,
    /** Stops the host in order and starts it again on the same home. */
    restartHost: async (): Promise<void> => {
      await host.shutdown();
      host = await boot();
    },
    /** Stops the server and starts it again on the same data; the host connects to it by itself. */
    restartServer: async (): Promise<void> => {
      await built.app.close();
      built = await serve(port);
      const { hostLink } = built;
      await new Promise<void>((resolve) => {
        const off = hostLink.onEvent((event) => {
          if (event.type !== 'folders.list') return;
          off();
          resolve();
        });
      });
    },
    close: async (): Promise<void> => {
      await web.client.close();
      await host.shutdown();
      await built.app.close();
      exit.mockRestore();
      process.chdir(cwd);
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
export type Whole = Awaited<ReturnType<typeof startWhole>>;
