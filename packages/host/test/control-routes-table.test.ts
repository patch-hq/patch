// Characterisation of every control route's validation answers, and the key gate
// on every registered route. The snapshot is the contract the route plumbing keeps.

import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { chatAuth, testControlDeps } from './helpers/controlDeps.js';
import { MemoryJobsStore } from '../src/jobs-interface.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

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
  ['POST', '/claude-mcp/save'],
  ['POST', '/claude-mcp/remove'],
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
  ['POST', '/internal/decide'],
  ['POST', '/internal/decisions'],
  ['POST', '/internal/report'],
  ['POST', '/internal/call'],
  ['POST', '/internal/end_call'],
  ['POST', '/internal/switch_call'],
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
        // The tool routes as a chat's tools server calls them, the rest as the CLI does.
        headers: url.startsWith('/internal/') ? chatAuth('c1') : AUTH,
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
    padRequest: async () => [],
    endOpenCall: async () => false,
    callChatNamed: async (from) => from,
    switchOpenCall: async () => ({ open: false }),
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
      claudeMcp: { save: async () => undefined, remove: async () => undefined },
      folders: {
        snapshot: () => ({ roots: [], recent: [] }),
        add: () => undefined,
        remove: () => false,
      },
      backends: { list: () => [], accounts: () => [] },
      models: async () => ({ models: [] }),
      components: { install: () => undefined, remove: () => undefined },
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
      ...withAvailability(fakeAccountService()),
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
      ...withAvailability(fakeAccountService()),
      emit: () => undefined,
      logger: silent,
      now: () => 1_700_000_000_000,
    });
    const chatId = await daemon.spawner.spawn({ folder });
    const app = await buildControl(wiredDeps(daemon));
    // Each call is made as a chat, or as the host (null).
    const calls: Array<[string | null, string, string, object?]> = [
      [chatId, 'POST', '/internal/send-to', { chatId, message: 'hi' }],
      [chatId, 'POST', '/internal/send-to', { chatId, message: 'hi' }],
      [chatId, 'POST', '/internal/send-to', { chatId: 'nope', message: 'hi' }],
      [chatId, 'POST', '/internal/send-back', { branchId: 'b' }],
      [null, 'POST', '/internal/doc/suggest', { chatId, path: 'a.md', find: 'a', replace: 'b' }],
      [null, 'POST', '/internal/doc/convert', { chatId, path: 'a.docx' }],
      [null, 'POST', '/internal/doc/export', { chatId, path: 'a.md', format: 'docx' }],
      [chatId, 'POST', '/internal/wake', { message: 'm', in: 60 }],
      ['nope', 'POST', '/internal/wake', { message: 'm', in: 60 }],
      [chatId, 'POST', '/internal/wake/status', {}],
      [chatId, 'POST', '/internal/wake/cancel', {}],
      [chatId, 'POST', '/internal/goal', { goals: [{ text: 'g' }] }],
      ['nope', 'POST', '/internal/goal', { goals: [{ text: 'g' }] }],
      [chatId, 'GET', '/internal/goal'],
      ['nope', 'GET', '/internal/goal'],
      [chatId, 'POST', '/internal/watch', { command: 'true', description: 'd', timeoutSec: 5 }],
      ['nope', 'POST', '/internal/watch', { command: 'true', description: 'd', timeoutSec: 5 }],
      [chatId, 'GET', '/internal/watch/t1/output?tail=-1'],
      [chatId, 'GET', '/internal/watch/t1/output'],
      [chatId, 'GET', '/internal/delegate'],
      [chatId, 'POST', '/internal/spawn', { folder }],
      [null, 'POST', '/internal/spawn', { folder: '/nonexistent-folder-xyz' }],
      [chatId, 'POST', '/internal/spawn', { folder, hidden: true, goal: 'g' }],
      [chatId, 'POST', '/internal/spawn', { folder, name: 'n' }],
      [null, 'GET', '/internal/history/x?limit=5'],
      [null, 'GET', '/internal/peek/x?limit=0'],
      [null, 'GET', '/internal/peek/x?limit=3'],
      [null, 'GET', '/internal/chats'],
      [null, 'GET', '/internal/chats?scope=open&limit=x'],
      [chatId, 'GET', '/internal/search-chats?query=q'],
      [chatId, 'GET', '/internal/activity'],
      [chatId, 'POST', `/internal/stop/${chatId}`, {}],
      [chatId, 'POST', '/internal/stop/nope', {}],
      [chatId, 'POST', '/internal/artifact', { path: 'x.html' }],
      [chatId, 'POST', '/internal/pad', { op: 'list' }],
      [chatId, 'POST', '/internal/view_file', { file_path: 'nope.png' }],
      [chatId, 'POST', '/internal/link_file', { file_path: '/nonexistent-xyz' }],
      [chatId, 'POST', '/internal/link_file', { file_path: 'relative' }],
      [chatId, 'POST', '/internal/notify', { message: 'm' }],
      ['nope', 'POST', '/internal/notify', { message: 'm' }],
      [chatId, 'POST', '/internal/ask_human', { task: 't' }],
      [chatId, 'POST', '/internal/ask_human_done', {}],
      [chatId, 'POST', '/internal/decide', { cards: [{ kind: 'text', title: 't' }] }],
      [chatId, 'POST', '/internal/decisions', {}],
      [chatId, 'POST', '/internal/report', { title: 't', body: 'b' }],
      [chatId, 'POST', '/internal/call', {}],
      [chatId, 'POST', '/internal/end_call', {}],
      [chatId, 'POST', '/internal/switch_call', { chat: 'x' }],
      [null, 'GET', '/internal/jobs'],
      [null, 'POST', '/internal/jobs/nope/enable', {}],
      [null, 'DELETE', '/internal/jobs/nope'],
      [null, 'GET', '/internal/jobs/nope/runs'],
      [null, 'GET', `/internal/files/${chatId}`],
      [null, 'GET', `/internal/files/${chatId}?path=..`],
      [null, 'GET', '/accounts'],
      [null, 'PUT', '/accounts/claude/order', { accountIds: ['a'] }],
      [null, 'POST', '/server-api', { method: 'GET', path: '/api/x' }],
      [null, 'GET', '/internal/diag/link'],
      [null, 'POST', '/internal/diag/drop-link', {}],
      [null, 'POST', '/internal/diag/flood-buffer', { chatId, count: 3 }],
      [null, 'POST', `/chats/${chatId}/disable`, {}],
      [null, 'POST', `/chats/${chatId}/model`, {}],
      [null, 'POST', `/chats/${chatId}/snooze`, {}],
      [null, 'POST', '/chats/nope/resume-now', {}],
      [null, 'POST', '/stop-chat', { chatId }],
      [null, 'POST', '/stop-chat', { chatId: 'nope' }],
      [null, 'POST', '/spawn-chat', { folder }],
      [null, 'POST', '/spawn-chat', { folder: '/nonexistent-folder-xyz' }],
      [null, 'POST', '/clean', {}],
    ];
    const answers: Record<string, unknown> = {};
    try {
      for (const [i, [caller, method, url, payload]] of calls.entries()) {
        const res = await app.inject({
          method: method as 'GET',
          url,
          headers: caller === null ? AUTH : chatAuth(caller),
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
