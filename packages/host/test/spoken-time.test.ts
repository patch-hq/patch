// spec/07 § Times in what the voice and the Manager read: the MCP tools an
// agent calls tell their times in the account's zone, zone named. (The
// formatter's own cases are in packages/wire/test/spoken-time.test.ts.)

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { testControlDeps, testChatToken } from './helpers/controlDeps.js';
import { MemoryJobsStore } from '../src/jobs-interface.js';
import { createMetaStore } from '../src/meta.js';
import { buildPatchToolsServer } from '../src/mcp.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { setAccountTimeZone } from '../src/accountTime.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

const MIN = 60_000;

// The chat tools an agent reads through MCP: every one tells its times in words,
// and a listed chat its link (spec/14 § Message links).
describe('cross-chat MCP tools carry spoken times and links', () => {
  it('tells times in whichever zone the account is set to, naming it', async () => {
    setAccountTimeZone('Pacific/Auckland');
    try {
      const res = (await client.callTool({ name: 'patch_list_chats', arguments: {} })) as {
        content: { text: string }[];
      };
      const r = JSON.parse(res.content[0]!.text) as { chats: { lastUpdatedSpoken: string }[] };
      expect(r.chats[0]!.lastUpdatedSpoken).toMatch(/GMT\+13, \d+ min ago$/);
    } finally {
      setAccountTimeZone('Europe/London');
    }
  });

  it('with no account zone set, the tool says so instead of telling a time in a guessed zone', async () => {
    setAccountTimeZone('');
    try {
      const res = (await client.callTool({ name: 'patch_list_chats', arguments: {} })) as {
        isError?: boolean;
        content: { text: string }[];
      };
      expect(res.isError).toBe(true);
      expect(res.content[0]!.text).toMatch(/account time zone is not set/);
    } finally {
      setAccountTimeZone('Europe/London');
    }
  });

  const LOCAL_KEY = 'test-local-key';
  const home = mkdtempSync(join(tmpdir(), 'patch-spk-'));
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: () => undefined,
    logger: pino({ level: 'silent' }),
  });
  const stamp = Date.now() - 9 * MIN;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let app: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let client: any;

  beforeAll(async () => {
    app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs: new MemoryJobsStore(),
        peekFromServer: async () => ({
          chat_state: {
            chatId: 'c1',
            lastUpdated: stamp,
            lastMessages: [{ role: 'assistant', content: 'done', seq: 3, ts: stamp }],
          },
          events: [{ type: 'chat.message', seq: 3, createdAt: stamp }],
          truncated: false,
          pending: [],
        }),
        historyFromServer: async () => ({
          events: [{ type: 'chat.message', seq: 3, createdAt: stamp }],
          pending: [],
        }),
        listAccountChats: async () => [
          { chatId: 'c1', hostId: 'd1', name: 'Delivery', lastUpdated: stamp },
        ],
        searchAccountChats: async () => ({
          results: [
            {
              chatId: 'c1',
              hostId: 'd1',
              name: 'Delivery',
              lastUpdated: stamp,
              excerpts: [{ seq: 3, role: 'assistant', text: 'done', ts: stamp }],
            },
          ],
          truncated: false,
          pending: [],
          chatsWithoutLog: 0,
        }),
        getActivity: async () => ({
          messages: [{ chatId: 'c1', text: 'hello', ts: stamp }],
          messagesTruncated: false,
        }),
      }),
    );
    const socketPath = join(mkdtempSync(join(tmpdir(), 's-')), 'd.sock');
    await app.listen({ path: socketPath });
    const server = buildPatchToolsServer({
      hostSocketPath: socketPath,
      chatToken: testChatToken('caller'),
    });
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test', version: '0.0.0' });
    await Promise.all([server.connect(serverT), client.connect(clientT)]);
  });

  afterAll(async () => {
    await client?.close();
    await app?.close();
  });

  const call = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    const res = (await client.callTool({ name, arguments: args })) as {
      content: { text: string }[];
    };
    return JSON.parse(res.content[0]!.text);
  };
  const SPOKEN =
    /^(\d\d:\d\d|[A-Z][a-z]+ \d+ [A-Z][a-z]+ \d\d:\d\d) (GMT|BST), (just now|\d+ min ago)$/;

  it('patch_peek: the chat, its last messages and its record entries', async () => {
    const r = (await call('patch_peek', { chatId: 'c1' })) as {
      chat_state: { lastUpdatedSpoken: string; lastMessages: { tsSpoken: string }[] };
      events: { createdAtSpoken: string }[];
    };
    expect(r.chat_state.lastUpdatedSpoken).toMatch(SPOKEN);
    expect(r.chat_state.lastMessages[0]!.tsSpoken).toMatch(SPOKEN);
    expect(r.events[0]!.createdAtSpoken).toMatch(SPOKEN);
  });

  it('patch_history: every record entry', async () => {
    const r = (await call('patch_history', { chatId: 'c1' })) as {
      events: { createdAtSpoken: string }[];
    };
    expect(r.events[0]!.createdAtSpoken).toMatch(SPOKEN);
  });

  it('patch_list_chats: every chat', async () => {
    const r = (await call('patch_list_chats', {})) as { chats: { lastUpdatedSpoken: string }[] };
    expect(r.chats[0]!.lastUpdatedSpoken).toMatch(SPOKEN);
  });

  it('patch_search_chats: each chat and each excerpt', async () => {
    const r = (await call('patch_search_chats', { query: 'done' })) as {
      results: { lastUpdatedSpoken: string; excerpts: { tsSpoken: string }[] }[];
    };
    expect(r.results[0]!.lastUpdatedSpoken).toMatch(SPOKEN);
    expect(r.results[0]!.excerpts[0]!.tsSpoken).toMatch(SPOKEN);
  });

  it('patch_activity: each message', async () => {
    const r = (await call('patch_activity', { since: 0, until: Date.now() })) as {
      messages: { tsSpoken: string }[];
    };
    expect(r.messages[0]!.tsSpoken).toMatch(SPOKEN);
  });

  it.each([
    ['patch_list_chats', {}, 'chats'],
    ['patch_list_open_chats', {}, 'chats'],
    ['patch_search_chats', { query: 'done' }, 'results'],
  ])('%s: each chat comes with the link that opens it', async (tool, args, key) => {
    const r = (await call(tool, args)) as Record<string, { link: string }[]>;
    expect(r[key]!.map((c) => c.link)).toEqual(['patch://chats/c1']);
  });
});
