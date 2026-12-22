// Which chats a chat may read and list (spec/03 § Cross-chat tools): itself and its lineage, until the
// account turns on `agentsControlChats`. Acting on a chat is covered in chat-actions-relay.test.ts.

import { beforeEach, describe, it, expect } from 'vitest';
import { agentsControlChatsOff, type ChatSummary } from '@patch/wire';
import { rowOnState, spawnedRow } from '../src/chat-row.js';
import { bridge } from './helpers/bridge-rig.js';
import { queryRig } from './helpers/query-rig.js';
import { chatRow } from './helpers/roster-rows.js';

const row = (chatId: string, over: Partial<ChatSummary> = {}): ChatSummary =>
  chatRow(chatId, {
    hostId: 'host-a',
    name: `Chat ${chatId}`,
    branches: [
      {
        branchId: `${chatId}-b0`,
        parentBranchId: null,
        forkFromSeq: null,
        label: 'main',
        createdAt: 0,
      },
    ],
    activeBranchId: `${chatId}-b0`,
    statusItems: [],
    todos: [],
    ...over,
  } as Partial<ChatSummary>);

const CHATS = ['parent', 'me', 'child', 'sub', 'stranger', 'elsewhere'];

const world = () =>
  queryRig(
    [
      row('parent'),
      row('me', { parentChatId: 'parent' }),
      row('child', { parentChatId: 'me' }),
      row('sub', { subagentOf: 'me' }),
      row('stranger'),
      row('elsewhere', { hostId: 'host-b' }),
    ],
    CHATS.map((chatId) => ({ chatId, content: `said in ${chatId}` })),
  );

/** One world for a test, and a fresh bridge over it for each ask. */
function asker() {
  const made = world();
  return async (event: Record<string, unknown>, switchOn = false) =>
    (await bridge(await made, switchOn).ask({ requestId: 'r1', ...event })) as Record<
      string,
      unknown
    >;
}
let ask: ReturnType<typeof asker>;
beforeEach(() => {
  ask = asker();
});

const refused = (tool: string) => ({
  ok: false,
  error: { code: 'forbidden', message: agentsControlChatsOff(tool) },
});

const reads = [
  ['patch_peek', { type: 'patch.peek.request' }],
  ['patch_history', { type: 'patch.history.request', fromSeq: 0 }],
] as const;

describe('reading a chat with the account switch off', () => {
  it.each(reads)('%s is refused outside the lineage, naming the switch', async (tool, request) => {
    const answer = await ask({ ...request, sourceChatId: 'me', targetChatId: 'stranger' });
    expect(answer).toMatchObject(refused(tool));
  });

  it.each(reads)('%s reads itself, its parent, its child and its subagent', async (_, request) => {
    for (const [sourceChatId, targetChatId] of [
      ['me', 'me'],
      ['me', 'parent'],
      ['me', 'child'],
      ['me', 'sub'],
      ['sub', 'me'],
    ]) {
      expect(await ask({ ...request, sourceChatId, targetChatId })).toMatchObject({ ok: true });
    }
  });

  it.each(reads)(
    '%s from a host’s own command line reads that host’s chats only',
    async (tool, request) => {
      const own = await ask({ ...request, sourceChatId: 'cli', targetChatId: 'stranger' });
      expect(own).toMatchObject({ ok: true });
      const other = await ask({ ...request, sourceChatId: 'cli', targetChatId: 'elsewhere' });
      expect(other).toMatchObject(refused(tool));
    },
  );

  it.each(reads)(
    '%s naming another host’s chat as its own reads nothing',
    async (tool, request) => {
      const answer = await ask({
        ...request,
        sourceChatId: 'elsewhere',
        targetChatId: 'elsewhere',
      });
      expect(answer).toMatchObject(refused(tool));
    },
  );

  it.each(reads)('%s reads any chat once the switch is on', async (_, request) => {
    const answer = await ask({ ...request, sourceChatId: 'me', targetChatId: 'stranger' }, true);
    expect(answer).toMatchObject({ ok: true });
  });

  it('waiting for a reply is refused outside the lineage', async () => {
    const answer = await ask({
      type: 'patch.reply.request',
      sourceChatId: 'me',
      targetChatId: 'stranger',
      localId: 'L1',
    });
    expect(answer).toMatchObject(refused("Waiting for that chat's reply"));
  });
});

describe('listing and searching with the account switch off', () => {
  const listed = async (sourceChatId: string, switchOn = false) => {
    const answer = await ask(
      { type: 'patch.list_chats.request', scope: 'all', sourceChatId },
      switchOn,
    );
    return (answer.chats as { chatId: string }[]).map((c) => c.chatId).sort();
  };
  const found = async (sourceChatId: string, switchOn = false) => {
    const answer = await ask(
      { type: 'patch.search_chats.request', query: 'chat', sourceChatId },
      switchOn,
    );
    return (answer.results as { chatId: string }[]).map((c) => c.chatId).sort();
  };
  const own = ['child', 'me', 'parent', 'stranger'];
  const everyone = ['child', 'elsewhere', 'me', 'parent', 'stranger'];

  it.each([
    ['a listing', listed],
    ['a search', found],
  ])('%s shows a chat itself and its lineage, and everything to the others', async (_, see) => {
    expect(await see('me')).toEqual(['child', 'me', 'parent']);
    expect(await see('stranger')).toEqual(['stranger']);
    expect(await see('cli')).toEqual(own);
    expect(await see('elsewhere')).toEqual([]);
    expect(await see('me', true)).toEqual(everyone);
  });

  it('a listing counts only what it shows', async () => {
    const answer = await ask({
      type: 'patch.list_chats.request',
      scope: 'all',
      sourceChatId: 'me',
    });
    expect(answer.chatCount).toBe(3);
  });
});

describe('patch_activity with the account switch off', () => {
  const activity = async (sourceChatId: string, switchOn = false) => {
    const answer = await ask(
      { type: 'patch.activity.request', sourceChatId, since: 0, until: 10_000 },
      switchOn,
    );
    return (answer.messages as { chatId: string }[]).map((m) => m.chatId).sort();
  };
  const own = ['child', 'me', 'parent', 'stranger', 'sub'];
  const everyone = ['child', 'elsewhere', 'me', 'parent', 'stranger', 'sub'];

  it('shows a chat what was said in itself and its lineage, and everything to the others', async () => {
    expect(await activity('me')).toEqual(['child', 'me', 'parent', 'sub']);
    expect(await activity('stranger')).toEqual(['stranger']);
    expect(await activity('cli')).toEqual(own);
    expect(await activity('elsewhere', true)).toEqual([]);
    expect(await activity('me', true)).toEqual(everyone);
  });

  it('shows a chat the server holds no row for nothing', async () => {
    expect(await activity('unheard-of')).toEqual([]);
  });
});

describe('the chat that started a chat', () => {
  const spawned = spawnedRow(
    { chatId: 'kid', hostId: 'h1', folder: '/p/a', parentChatId: 'me' },
    null,
    0,
  );

  it('is kept on the row from chat.spawned, and through the host’s later reports', () => {
    expect(spawned.parentChatId).toBe('me');
    const state = { type: 'chat.state', chatId: 'kid', permissionMode: 'auto', lastUpdated: 5 };
    expect(rowOnState(spawned, state as never, 5, new Set()).parentChatId).toBe('me');
  });

  it('is absent where chat.spawned named none', () => {
    const alone = spawnedRow({ chatId: 'solo', hostId: 'h1', folder: '/p/a' }, null, 0);
    expect(alone).not.toHaveProperty('parentChatId');
  });
});
