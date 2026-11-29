// spec/07 § Times in what the voice and the Manager read — the one formatter
// every cross-chat tool uses, and the MCP tools that go through it.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control.js';
import { MemoryJobsStore } from '../src/jobs-interface.js';
import { createMetaStore } from '../src/meta.js';
import { buildPatchToolsServer } from '../src/mcp.js';
import { createMockSdkBackend } from '../src/sdkBackend.js';
import {
  relativeWords,
  spokenClock,
  spokenNow,
  spokenTime,
  withSpokenTimes,
} from '../src/spokenTime.js';

// Sunday 29 November 2026, 08:23 in London (UTC+0 in winter).
const NOW = Date.UTC(2026, 10, 29, 8, 23);
const MIN = 60_000;
const HOUR = 60 * MIN;
const LONDON = 'Europe/London';

describe('spokenTime', () => {
  it('today: the clock time and how long ago', () => {
    expect(spokenTime(NOW - 9 * MIN, NOW, LONDON)).toBe('08:14, 9 min ago');
    expect(spokenTime(NOW - 20_000, NOW, LONDON)).toBe('08:22, just now');
  });

  it('another day: the day comes with the time', () => {
    expect(spokenTime(NOW - 26 * HOUR, NOW, LONDON)).toBe('Saturday 28 November 06:23, 26 h ago');
    expect(spokenTime(NOW - 5 * 24 * HOUR, NOW, LONDON)).toBe(
      'Tuesday 24 November 08:23, 5 days ago',
    );
  });

  it('another year: the year is said', () => {
    expect(spokenClock(Date.UTC(2025, 11, 31, 23, 5), NOW, LONDON)).toBe(
      'Wednesday 31 December 2025 23:05',
    );
  });

  it('is told in the zone it is given, with the day taken in that zone', () => {
    // 23:30 UTC on 28 Nov is already the 29th in Auckland (UTC+13).
    const at = Date.UTC(2026, 10, 28, 23, 30);
    expect(spokenClock(at, NOW, 'Pacific/Auckland')).toBe('12:30');
    expect(spokenClock(at, NOW, LONDON)).toBe('Saturday 28 November 23:30');
  });

  it('a time ahead reads as ahead', () => {
    expect(relativeWords(-5 * MIN)).toBe('in 5 min');
    expect(spokenTime(NOW + 2 * HOUR, NOW, LONDON)).toBe('10:23, in 2 h');
  });

  it('now carries its day', () => {
    expect(spokenNow(NOW, LONDON)).toBe('Sunday 29 November 08:23');
  });
});

describe('withSpokenTimes', () => {
  it('adds a spoken sibling beside every moment, at any depth, and leaves the rest alone', () => {
    const out = withSpokenTimes(
      {
        chat_state: {
          lastUpdated: NOW - 9 * MIN,
          lastMessages: [{ role: 'user', content: 'hi', seq: 1, ts: NOW - 2 * HOUR }],
        },
        events: [{ seq: 2, createdAt: NOW - 26 * HOUR }, { seq: 3 }],
        note: 12,
      },
      NOW,
      LONDON,
    );
    expect(out).toEqual({
      chat_state: {
        lastUpdated: NOW - 9 * MIN,
        lastUpdatedSpoken: '08:14, 9 min ago',
        lastMessages: [
          { role: 'user', content: 'hi', seq: 1, ts: NOW - 2 * HOUR, tsSpoken: '06:23, 2 h ago' },
        ],
      },
      events: [
        {
          seq: 2,
          createdAt: NOW - 26 * HOUR,
          createdAtSpoken: 'Saturday 28 November 06:23, 26 h ago',
        },
        { seq: 3 },
      ],
      note: 12,
    });
  });

  it('a missing time (null) gets no spoken form', () => {
    expect(withSpokenTimes({ ts: null }, NOW, LONDON)).toEqual({ ts: null });
  });
});

// The chat tools an agent reads through MCP: every one tells its times in words.
describe('cross-chat MCP tools carry spoken times', () => {
  const LOCAL_KEY = 'test-local-key';
  const home = mkdtempSync(join(tmpdir(), 'patch-spk-'));
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    oauthAccessToken: 'tok',
    emit: () => undefined,
    logger: pino({ level: 'silent' }),
  });
  const stamp = Date.now() - 9 * MIN;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let app: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let client: any;

  beforeAll(async () => {
    app = await buildControl({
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
      }),
      historyFromServer: async () => ({
        events: [{ type: 'chat.message', seq: 3, createdAt: stamp }],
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
        chatsWithoutLog: 0,
      }),
      getActivity: async () => ({
        messages: [{ chatId: 'c1', text: 'hello', ts: stamp }],
        messagesTruncated: false,
      }),
    });
    const socketPath = join(mkdtempSync(join(tmpdir(), 's-')), 'd.sock');
    await app.listen({ path: socketPath });
    const server = buildPatchToolsServer({
      hostSocketPath: socketPath,
      chatId: 'caller',
      localKey: LOCAL_KEY,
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
  const SPOKEN = /^(\d\d:\d\d|[A-Z][a-z]+ \d+ [A-Z][a-z]+ \d\d:\d\d), (just now|\d+ min ago)$/;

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
});
