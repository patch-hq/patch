// Characterisation of every control route's validation answers, and the key gate
// on every registered route. The snapshot is the contract the route plumbing keeps.

import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { testControlDeps } from './helpers/controlDeps.js';
import { MemoryJobsStore } from '../src/jobs-interface.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/sdkBackend.js';
import { RemoteRelayError } from '../src/remote-relay.js';
import { fakeAccountService } from '../src/testingAccountService.js';

// Every route buildControl registers, read off fastify as each one is added.
const registered = vi.hoisted(() => [] as Array<[string, string]>);
vi.mock('fastify', async (importOriginal) => {
  const real = await importOriginal<typeof import('fastify')>();
  const wrapped = ((options: object) => {
    const app = real.default(options);
    app.addHook('onRoute', (route) => {
      for (const method of ([] as string[]).concat(route.method)) {
        if (route.url !== '/healthz') registered.push([method, route.url.replace(/:\w+/g, 'x')]);
      }
    });
    return app;
  }) as unknown as typeof real.default;
  return { ...real, default: wrapped };
});

const KEY = 'local-secret';
const AUTH = { authorization: `Bearer ${KEY}` };

const ROUTES: Array<[string, string]> = [
  ['GET', '/chats/unreadable'],
  ['GET', '/chats/folders'],
  ['GET', '/chats/nope'],
  ['GET', '/list'],
  ['POST', '/spawn-chat'],
  ['POST', '/stop-chat'],
  ['POST', '/clean'],
  ['GET', '/host'],
  ['GET', '/folders'],
  ['POST', '/folders/add'],
  ['POST', '/folders/remove'],
  ['GET', '/claude-settings'],
  ['POST', '/claude-settings'],
  ['POST', '/claude-settings/memory/delete'],
  ['POST', '/server-api'],
  ['GET', '/server-events'],
  ['GET', '/accounts'],
  ['GET', '/internal/tool-prompts'],
  ['GET', '/internal/accounts'],
  ['PUT', '/accounts/claude/order'],
  ['PUT', '/accounts/claude/strategy'],
  ['GET', '/backends'],
  ['GET', '/models'],
  ['POST', '/components/install'],
  ['POST', '/components/remove'],
  ['POST', '/update'],
  ['POST', '/stop'],
  ['GET', '/internal/diag/link'],
  ['POST', '/internal/diag/drop-link'],
  ['POST', '/internal/diag/flood-buffer'],
  ['GET', '/internal/diag/resume/x'],
  ['GET', '/internal/peek/x'],
  ['POST', '/internal/send-to'],
  ['POST', '/internal/send-back'],
  ['POST', '/internal/doc/suggest'],
  ['POST', '/internal/doc/comment'],
  ['POST', '/internal/doc/reply'],
  ['POST', '/internal/doc/convert'],
  ['POST', '/internal/doc/export'],
  ['POST', '/internal/wake'],
  ['POST', '/internal/wake/status'],
  ['POST', '/internal/wake/cancel'],
  ['POST', '/internal/goal'],
  ['POST', '/internal/goal/finish'],
  ['POST', '/internal/goal/appeal'],
  ['GET', '/internal/goal'],
  ['POST', '/internal/watch'],
  ['GET', '/internal/watch'],
  ['GET', '/internal/watch/t1'],
  ['POST', '/internal/watch/t1/stop'],
  ['POST', '/internal/browser/handoff'],
  ['GET', '/internal/browser/tabs'],
  ['POST', '/internal/delegate'],
  ['POST', '/internal/delegate/send'],
  ['GET', '/internal/delegate'],
  ['POST', '/internal/delegate/stop'],
  ['POST', '/internal/spawn'],
  ['GET', '/internal/history/x'],
  ['POST', '/internal/timers'],
  ['POST', '/internal/screens'],
  ['GET', '/internal/chats'],
  ['GET', '/internal/search-chats'],
  ['GET', '/internal/activity'],
  ['POST', '/internal/stop/x'],
  ['POST', '/internal/artifact'],
  ['POST', '/internal/pad'],
  ['POST', '/internal/meeting-notes'],
  ['POST', '/internal/view_file'],
  ['POST', '/internal/link_file'],
  ['POST', '/internal/notify'],
  ['POST', '/internal/phone'],
  ['POST', '/internal/ask_human'],
  ['POST', '/internal/ask_human_done'],
  ['POST', '/internal/surface'],
  ['POST', '/internal/call'],
  ['POST', '/internal/end_call'],
  ['GET', '/internal/jobs'],
  ['POST', '/internal/jobs'],
  ['DELETE', '/internal/jobs/j1'],
  ['POST', '/internal/jobs/j1/enable'],
  ['POST', '/internal/jobs/j1/disable'],
  ['GET', '/internal/jobs/j1/runs'],
  ['GET', '/internal/jobs/j1/webhooks'],
  ['PATCH', '/internal/jobs/j1'],
  ['GET', '/internal/jobs/j1/runs?limit=abc'],
  ['GET', '/internal/files/c1?path=..%2F..'],
  ['GET', '/internal/files/c1'],
];

const silent = pino({ level: 'silent' });

async function sweep(app: Awaited<ReturnType<typeof buildControl>>) {
  const out: Record<string, { status: number; body: unknown }> = {};
  for (const [method, url] of ROUTES) {
    for (const [label, payload] of [
      ['empty', {}],
      ['junk', { chatId: 42, path: 7, unknownField: true }],
    ] as const) {
      const res = await app.inject({
        method: method as 'GET',
        url,
        headers: AUTH,
        ...(method === 'GET' || method === 'DELETE' ? {} : { payload }),
      });
      let body: unknown;
      try {
        body = res.json();
      } catch {
        body = res.body;
      }
      out[`${method} ${url} ${method === 'GET' || method === 'DELETE' ? '' : label}`.trim()] = {
        status: res.statusCode,
        body,
      };
    }
  }
  return out;
}

const NOW = 1_700_000_000_000;

/** Every dep a route can reach, answering the way a quiet host would. */
function wiredDeps(daemon: Daemon) {
  return testControlDeps({
    localKey: KEY,
    daemon,
    jobs: new MemoryJobsStore({ now: () => 1_700_000_000_000 }),
    emitWire: () => undefined,
    peekFromServer: async () =>
      ({ chat_state: { id: 'x' }, events: [], truncated: false }) as never,
    historyFromServer: async () => ({ events: [] }) as never,
    listAccountChats: async () => [],
    searchAccountChats: async () => ({ results: [{ hostId: 'h', chatId: 'c' }] }) as never,
    getActivity: async () => ({ items: [] }) as never,
    accountsRpc: async () => ({ accounts: [] }) as never,
    serverApi: async () => ({ status: 200, body: { ok: true } }),
    publishArtifact: async () => ({ url: 'u' }) as never,
    serverLink: {
      diagnostics: () => ({ connected: true }) as never,
      dropLink: () => true,
      floodBuffer: () => 5,
    } as never,
    isHostOnline: () => false,
    sendToRemoteChat: async (req) => {
      throw new RemoteRelayError('chat_not_found', `chat not found: ${req.targetChatId}`);
    },
    stopRemoteChat: async (req) => {
      throw new RemoteRelayError('chat_not_found', `chat not found: ${req.targetChatId}`);
    },
    padRequest: async () => [],
    endOpenCall: async () => false,
    onShutdown: () => undefined,
    heldAccounts: () => [],
    toolPromptOverrides: () => ({}),
    timers: async () => 'ok',
    screens: async () => 'ok',
    serverEvents: {
      subscribe: ({ onEnd }) => {
        setImmediate(() => onEnd('closed'));
        return () => undefined;
      },
    },
    meetingAgentEdit: () => 'edited',
    host: {
      describe: () => ({}) as never,
      folders: {
        snapshot: () => ({ roots: [], recent: [] }),
        add: () => undefined,
        remove: () => false,
      },
      backends: { list: () => [], accounts: () => [] },
      models: async () => ({ models: [] }),
      components: { install: () => undefined, remove: () => undefined },
      claudeSettings: {
        snapshot: () => ({ settingsJson: '{}', memories: [] }),
        set: () => undefined,
        deleteMemory: () => undefined,
      },
      update: async () => ({ applied: false, message: 'none' }),
    },
  });
}

describe('control route table', () => {
  it('a wired host answers every route the same way', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-routes-'));
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: createMockSdkBackend(),
      accountService: fakeAccountService(),
      emit: () => undefined,
      logger: silent,
      now: () => NOW,
    });
    const app = await buildControl(wiredDeps(daemon));
    try {
      expect(await sweep(app)).toMatchSnapshot();
    } finally {
      await app.close();
    }
  });

  it('refuses every registered route but /healthz without the key', async () => {
    const app = await buildControl(testControlDeps({ localKey: KEY }));
    try {
      expect(registered.length).toBeGreaterThan(80);
      for (const [method, url] of registered) {
        const res = await app.inject({ method: method as 'GET', url });
        expect([method, url, res.statusCode]).toEqual([method, url, 401]);
      }
      expect((await app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('a wired host answers the routes with real handlers the same way', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-routes-wired-'));
    const folder = mkdtempSync(join(tmpdir(), 'patch-routes-folder-'));
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: createMockSdkBackend(),
      accountService: fakeAccountService(),
      emit: () => undefined,
      logger: silent,
      now: () => 1_700_000_000_000,
    });
    const chatId = await daemon.spawner.spawn({ folder });
    const app = await buildControl(wiredDeps(daemon));
    const calls: Array<[string, string, object?]> = [
      ['POST', '/internal/send-to', { chatId, message: 'hi', callerChatId: chatId }],
      ['POST', '/internal/send-to', { chatId, message: 'hi', callerChatId: chatId }],
      ['POST', '/internal/send-to', { chatId: 'nope', message: 'hi', callerChatId: chatId }],
      ['POST', '/internal/send-back', { chatId, branchId: 'b' }],
      ['POST', '/internal/doc/suggest', { chatId, path: 'a.md', find: 'a', replace: 'b' }],
      ['POST', '/internal/doc/convert', { chatId, path: 'a.docx' }],
      ['POST', '/internal/doc/export', { chatId, path: 'a.md', format: 'docx' }],
      ['POST', '/internal/wake', { chatId, message: 'm', in: 60 }],
      ['POST', '/internal/wake', { chatId: 'nope', message: 'm', in: 60 }],
      ['POST', '/internal/wake/status', { chatId }],
      ['POST', '/internal/wake/cancel', { chatId }],
      ['POST', '/internal/goal', { chatId, goal: 'g' }],
      ['POST', '/internal/goal', { chatId: 'nope', goal: 'g' }],
      ['POST', '/internal/goal/finish', { chatId, verdict: 'met', reason: 'r' }],
      ['GET', `/internal/goal?chatId=${chatId}`],
      ['GET', '/internal/goal?chatId=nope'],
      ['POST', '/internal/watch', { chatId, command: 'true', description: 'd', timeoutSec: 5 }],
      [
        'POST',
        '/internal/watch',
        { chatId: 'nope', command: 'true', description: 'd', timeoutSec: 5 },
      ],
      ['GET', `/internal/watch/t1/output?chatId=${chatId}&tail=-1`],
      ['GET', `/internal/watch/t1/output?chatId=${chatId}`],
      ['GET', `/internal/delegate?chatId=${chatId}`],
      ['POST', '/internal/spawn', { folder, callerChatId: chatId }],
      ['POST', '/internal/spawn', { folder: '/nonexistent-folder-xyz' }],
      ['POST', '/internal/spawn', { folder, host: 'other', hidden: true, callerChatId: chatId }],
      ['POST', '/internal/spawn', { folder, host: 'other', callerChatId: chatId }],
      ['GET', '/internal/history/x?limit=5'],
      ['GET', '/internal/peek/x?limit=0'],
      ['GET', '/internal/peek/x?limit=3'],
      ['GET', '/internal/chats'],
      ['GET', '/internal/chats?scope=open&limit=x'],
      ['GET', `/internal/search-chats?callerChatId=${chatId}&query=q`],
      ['GET', `/internal/activity?callerChatId=${chatId}`],
      ['POST', `/internal/stop/${chatId}`, { callerChatId: chatId }],
      ['POST', '/internal/stop/nope', { callerChatId: chatId }],
      ['POST', '/internal/artifact', { path: 'x.html', callerChatId: chatId }],
      ['POST', '/internal/pad', { op: 'list', callerChatId: chatId }],
      ['POST', '/internal/view_file', { file_path: 'nope.png', callerChatId: chatId }],
      ['POST', '/internal/link_file', { file_path: '/nonexistent-xyz', callerChatId: chatId }],
      ['POST', '/internal/link_file', { file_path: 'relative', callerChatId: chatId }],
      ['POST', '/internal/notify', { callerChatId: chatId, message: 'm' }],
      ['POST', '/internal/notify', { callerChatId: 'nope', message: 'm' }],
      ['POST', '/internal/ask_human', { callerChatId: chatId, task: 't' }],
      ['POST', '/internal/ask_human_done', { callerChatId: chatId }],
      ['POST', '/internal/surface', { callerChatId: chatId, summary: 's' }],
      ['POST', '/internal/call', { callerChatId: chatId }],
      ['POST', '/internal/end_call', { callerChatId: chatId }],
      ['GET', '/internal/jobs'],
      ['POST', '/internal/jobs/nope/enable', {}],
      ['DELETE', '/internal/jobs/nope'],
      ['GET', '/internal/jobs/nope/runs'],
      ['GET', `/internal/files/${chatId}`],
      ['GET', `/internal/files/${chatId}?path=..`],
      ['GET', '/accounts'],
      ['PUT', '/accounts/claude/order', { accountIds: ['a'] }],
      ['POST', '/server-api', { method: 'GET', path: '/api/x' }],
      ['GET', '/internal/diag/link'],
      ['POST', '/internal/diag/drop-link', {}],
      ['POST', '/internal/diag/flood-buffer', { chatId, count: 3 }],
      ['POST', `/chats/${chatId}/disable`, {}],
      ['POST', `/chats/${chatId}/model`, {}],
      ['POST', `/chats/${chatId}/snooze`, {}],
      ['POST', '/chats/nope/resume-now', {}],
      ['POST', '/stop-chat', { chatId }],
      ['POST', '/stop-chat', { chatId: 'nope' }],
      ['POST', '/spawn-chat', { folder }],
      ['POST', '/spawn-chat', { folder: '/nonexistent-folder-xyz' }],
      ['POST', '/clean', {}],
    ];
    const answers: Record<string, unknown> = {};
    try {
      for (const [i, [method, url, payload]] of calls.entries()) {
        const res = await app.inject({
          method: method as 'GET',
          url,
          headers: AUTH,
          ...(payload ? { payload } : {}),
        });
        const text = res.body
          .replaceAll(chatId, '<chat>')
          .replaceAll(folder, '<folder>')
          // Before the digit-run rule: a UUID tail with 11+ digits would otherwise be eaten by it.
          .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid>')
          .replace(/\d{11,}/g, 'N')
          // A spoken time is worded against today ("…, 1118 days ago"), so the count moves daily.
          .replace(/\d+ days ago/g, 'N days ago')
          .replace(/[0-9A-HJKMNP-TV-Z]{26}/g, '<id>');
        answers[`${i} ${method} ${url.replaceAll(chatId, '<chat>')}`] = {
          status: res.statusCode,
          body: text,
        };
      }
      expect(answers).toMatchSnapshot();
    } finally {
      await app.close();
    }
  });
});
