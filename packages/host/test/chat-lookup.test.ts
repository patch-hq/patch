// spec/07 § The voice agent and the chat's agent — finding and reading other
// chats from any call: one lookup, server-routed, hidden, snoozed and archived chats included.

import { applyGoalInput, goalSetOf, goalSetView } from '../src/chat/goalSet.js';
import { describe, test, expect, vi, beforeAll } from 'vitest';
import { setAccountTimeZone } from '../src/accountTime.js';
import {
  ChatLookupError,
  createChatLookup,
  MANAGER_CHAT_ID,
  resolveChat,
  type ChatEntry,
  openChatsRoster,
} from '../src/audio/chatLookup.js';

// 2001-09-09 01:46:40 UTC; times are told in the account's zone, pinned to UTC here.
beforeAll(() => setAccountTimeZone('UTC'));
const NOW = 1_000_000_000_000;

const CHATS: ChatEntry[] = [
  { chatId: MANAGER_CHAT_ID, name: 'Manager', folder: '/t/manager', status: 'active' },
  {
    chatId: 'c-garden',
    name: 'Garden planning',
    folder: '/p/garden',
    status: 'active',
    hidden: false,
    snoozed: false,
    job: false,
    chatStatus: 'running',
    lastUpdated: NOW - 5 * 60_000,
  },
  {
    chatId: 'c-bus',
    name: 'Bus watcher',
    folder: '/p/bus',
    status: 'active',
    hidden: false,
    snoozed: false,
    job: false,
    chatStatus: 'idle',
    lastUpdated: NOW - 2 * 3_600_000,
  },
  {
    chatId: 'c-bus2',
    name: 'Bus timetable import',
    folder: '/p/bus-import',
    status: 'active',
    hidden: false,
    snoozed: false,
    job: false,
    chatStatus: 'idle',
    lastUpdated: NOW - 60_000,
  },
  { chatId: 'c-old', name: 'Old thing', folder: '/p/old', status: 'archived' },
  {
    chatId: 'c-hidden',
    name: 'Quarterly invoices',
    folder: '/p/invoices',
    status: 'active',
    hidden: true,
    snoozed: false,
    job: false,
    chatStatus: 'idle',
    lastUpdated: NOW - 3_600_000,
  },
  {
    chatId: 'c-snoozed',
    name: 'Passport renewal',
    folder: '/p/passport',
    status: 'active',
    hidden: false,
    snoozed: true,
    chatStatus: 'idle',
    lastUpdated: NOW - 3_600_000,
  },
  {
    chatId: 'c-remote',
    name: 'Laptop build',
    folder: '/p/build',
    status: 'active',
    hidden: false,
    snoozed: false,
    job: false,
    chatStatus: 'idle',
    lastUpdated: NOW - 60_000,
  },
];

// `chat_state` as the server's patch_peek builds it, whichever host the chat is on.
const peekChat = vi.fn(async (chatId: string, _caller: string) => ({
  chatId,
  hostId: chatId === 'c-remote' ? 'host-laptop' : 'host-here',
  statusSummary: 'Drafting the planting plan',
  goalSet: goalSetView(
    applyGoalInput(
      null,
      goalSetOf([{ text: 'A plan for spring' }, { text: 'order seeds' }, { text: 'measure beds' }]),
      NOW,
    ),
    false,
    false,
  ),
  lastMessages: [
    {
      role: 'user',
      sender: { kind: 'person' },
      content: '[voice • phone] what should go in the north bed?',
      seq: 4,
      ts: NOW - 9 * 60_000,
    },
    {
      role: 'user',
      sender: { kind: 'chat', chatId: 'c9', title: 'Seed orders' },
      content: 'the peas have arrived',
      seq: 5,
      ts: NOW - 9 * 60_000,
    },
    {
      role: 'assistant',
      sender: { kind: 'agent' },
      content: 'Ferns and hostas do well in shade.',
      seq: 5,
      ts: NOW - 26 * 3_600_000,
    },
  ],
}));

const CALLER = 'c-caller';
const OPEN_CHATS = CHATS.filter((c) => c.status !== 'archived');
const makeLookup = (
  all: () => Promise<ChatEntry[]> = async () => CHATS,
  open: () => Promise<ChatEntry[]> = async () => OPEN_CHATS,
) => {
  const listed = (_caller: string, scope: 'all' | 'open') => (scope === 'open' ? open() : all());
  return {
    peekChat,
    tools: createChatLookup({ now: () => NOW, listChats: listed, chatsUnasked: listed, peekChat }),
  };
};

describe('naming a chat', () => {
  const lookup = (own: ChatEntry[]) => {
    const listChats = vi.fn(async () => CHATS);
    const peek = vi.fn(async () => ({}));
    const chatsUnasked = async () => own;
    return {
      listChats,
      peek,
      tools: createChatLookup({ now: () => NOW, listChats, chatsUnasked, peekChat: peek }),
    };
  };
  const garden = CHATS.find((c) => c.name?.toLowerCase().includes('garden'))!;

  test('asks to see every chat only when the caller’s own do not hold the name', async () => {
    const own = lookup([garden]);
    await own.tools.chatStatus(garden.name!, CALLER);
    await own.tools.chatStatus(garden.chatId, CALLER);
    expect(own.listChats).not.toHaveBeenCalled();
    const none = lookup([]);
    await none.tools.chatStatus(garden.name!, CALLER);
    expect(none.listChats).toHaveBeenCalledWith(CALLER, 'all');
  });

  test('a full id says which chat by itself, so only its use is asked about', async () => {
    const id = '01M3N32N9T7V75JCV7XHY9NRHM';
    const { tools, listChats, peek } = lookup([]);
    await tools.chatStatus(id, CALLER);
    expect(listChats).not.toHaveBeenCalled();
    expect(peek).toHaveBeenCalledWith(id, CALLER);
  });
});

describe('find_chats', () => {
  test('the Manager is found by its name, from another chat', async () => {
    const { tools } = makeLookup();
    expect(await tools.findChats('manager', CALLER)).toContain('"Manager"');
  });

  test('an empty query lists the most recent chats, never the Manager', async () => {
    const { tools } = makeLookup();
    const out = await tools.findChats('', CALLER);
    expect(out).not.toContain(MANAGER_CHAT_ID);
    const lines = out.split('\n');
    expect(lines[0]).toBe('Active chats:');
    expect(lines[1]).toContain('Bus timetable import');
    expect(out).toContain(
      '"Garden planning" (garden, active, working, last active 01:41 UTC, 5 min ago)',
    );
    expect(out).toContain(
      '"Bus watcher" (bus, active, idle, last active Saturday 8 September 23:46 UTC, 2 h ago)',
    );
  });

  test('a query keeps the chats whose name or folder matches', async () => {
    const { tools } = makeLookup();
    const out = await tools.findChats('bus', CALLER);
    expect(out.split('\n').filter((l) => l.startsWith('"'))).toHaveLength(2);
    expect(out).not.toContain('Garden');
    expect(await tools.findChats('zebra', CALLER)).toBe('No chat matches "zebra".');
  });

  test('a query naming a project finds its chats whatever their titles, active ones first, each line naming the project', async () => {
    const bcyc = (id: string, name: string, extra: Partial<ChatEntry>): ChatEntry => ({
      chatId: id,
      name,
      folder: '/home/u/projects/bcyc',
      status: 'active',
      hidden: false,
      snoozed: false,
      job: false,
      chatStatus: 'idle',
      lastUpdated: NOW - 3_600_000,
      ...extra,
    });
    const chats: ChatEntry[] = [
      bcyc('b-old', 'Briefing: older', { hidden: true }),
      bcyc('b-run', 'Run consultation searches and todos', {}),
      bcyc('b-brief', 'Briefing: council', { lastUpdated: NOW - 60_000 }),
      {
        ...CHATS[1]!,
        chatId: 'c-bcyc-title',
        name: 'bcyc leftovers',
        folder: '/p/misc',
        hidden: true,
      },
    ];
    const { tools } = makeLookup(
      async () => chats,
      async () => chats,
    );
    const out = await tools.findChats('bcyc', CALLER, 'all');
    const lines = out.split('\n').filter((l) => l.startsWith('"'));
    expect(lines[0]).toContain('"Briefing: council" (bcyc, active');
    expect(lines[1]).toContain('"Run consultation searches and todos" (bcyc, active');
    expect(lines.slice(2).every((l) => !l.includes('(bcyc, active'))).toBe(true);
    // The path above the project folder is not a project name.
    expect(await tools.findChats('projects', CALLER, 'all')).toBe('No chat matches "projects".');
  });

  test('archived chats are found too, and say they are archived', async () => {
    const { tools } = makeLookup();
    expect(await tools.findChats('old', CALLER)).toBe(
      'No active chats match "old"; 1 archived one does: call find_chats with scope all to list them.',
    );
    expect(await tools.findChats('old', CALLER, 'all')).toBe(
      'Archived chats:\n"Old thing" (old, archived)\nIds for calling a tool back, never to be said aloud:\nOld thing = c-old',
    );
  });

  test('hidden and snoozed chats are found too, and say so', async () => {
    const { tools } = makeLookup();
    expect(await tools.findChats('invoices', CALLER, 'all')).toContain(
      '"Quarterly invoices" (invoices, hidden, idle, last active 00:46 UTC, 1 h ago)',
    );
    expect(await tools.findChats('passport', CALLER, 'all')).toContain(
      '"Passport renewal" (passport, snoozed, idle, last active 00:46 UTC, 1 h ago)',
    );
  });

  describe('a query matching active and hidden chats', () => {
    const twoShelves: ChatEntry[] = [
      {
        chatId: 'h-old',
        name: 'Crow Lane contact',
        folder: '/p/crow',
        status: 'active',
        hidden: true,
        snoozed: false,
        job: false,
        chatStatus: 'idle',
        lastUpdated: NOW - 2 * 86_400_000,
      },
      {
        chatId: 'a-new',
        name: 'Crow Lane survey',
        folder: '/p/crow-survey',
        status: 'active',
        hidden: false,
        snoozed: false,
        job: false,
        chatStatus: 'idle',
        lastUpdated: NOW - 10 * 86_400_000,
      },
      {
        chatId: 'a-newer',
        name: 'Crow Lane leaflets',
        folder: '/p/crow-leaflets',
        status: 'active',
        hidden: false,
        snoozed: false,
        job: false,
        chatStatus: 'running',
        lastUpdated: NOW - 3 * 86_400_000,
      },
    ];
    const lookup = (): ReturnType<typeof makeLookup>['tools'] =>
      makeLookup(
        async () => twoShelves,
        async () => twoShelves,
      ).tools;

    test('scope all lists the active ones first and labels the hidden one', async () => {
      const out = await lookup().findChats('crow lane', CALLER, 'all');
      const lines = out.split('\n');
      expect(lines.slice(0, 5)).toEqual([
        'Active chats:',
        expect.stringContaining('"Crow Lane leaflets" (crow-leaflets, active, working'),
        expect.stringContaining('"Crow Lane survey" (crow-survey, active, idle'),
        'Hidden chats:',
        expect.stringMatching(
          /^"Crow Lane contact" \(crow, hidden, idle, last active .*2 days ago\)$/,
        ),
      ]);
    });

    test('the default scope leaves the hidden one out and mentions it', async () => {
      const out = await lookup().findChats('crow lane', CALLER);
      expect(out).not.toContain('"Crow Lane contact"');
      expect(out).not.toContain('Hidden chats:');
      expect(out).toContain('Also 1 hidden chats match: call find_chats with scope all.');
    });

    test('when only hidden chats match, the default scope counts them and does not list them', async () => {
      const out = await lookup().findChats('contact', CALLER);
      expect(out).toBe(
        'No active chats match "contact"; 1 hidden one does: call find_chats with scope all to list them.',
      );
      expect(out).not.toContain('Crow Lane contact"');
    });

    test('an empty query ranks active first and counts the rest by default', async () => {
      const out = await lookup().findChats('', CALLER);
      expect(out).not.toContain('Crow Lane contact"');
      expect(out).toContain('Also 1 hidden open chats: call find_chats with scope all');
      expect(await lookup().findChats('', CALLER, 'all')).toMatch(
        /Active chats:[\s\S]*Hidden chats:\n"Crow Lane contact"/,
      );
    });
  });

  test('no list a voice reads carries an id in its lines; ids sit in a separate block', async () => {
    const { tools } = makeLookup();
    for (const out of [await tools.findChats('', CALLER), await tools.findChats('bus', CALLER)]) {
      const [lines, refs] = out.split('Ids for calling a tool back, never to be said aloud:');
      expect(lines).not.toMatch(/c-[a-z]+/);
      expect(refs).toContain('Bus watcher = c-bus');
    }
  });

  test('a hidden chat resolves as a send/switch/status target', async () => {
    const { tools } = makeLookup();
    expect((await tools.resolve('quarterly invoices', CALLER)).chatId).toBe('c-hidden');
  });

  test('a list the host cannot get is an error, not an empty answer', async () => {
    const offline = async (): Promise<ChatEntry[]> => {
      throw new Error('the server link is offline');
    };
    const { tools } = makeLookup(offline, offline);
    await expect(tools.findChats('', CALLER)).rejects.toThrow('offline');
  });
});

describe('open chats', () => {
  // The real shape: a few chats a person works in, thousands hidden (most started by jobs).
  const account = (visible: number, hidden: number): ChatEntry[] => [
    ...Array.from({ length: visible }, (_, i) => ({
      chatId: `v-${i}`,
      name: `Chat ${i}`,
      folder: `/p/${i}`,
      status: 'active',
      hidden: false,
      snoozed: i === 1,
      job: false,
      chatStatus: 'idle',
      lastUpdated: NOW - i * 3_600_000,
    })),
    ...Array.from({ length: hidden }, (_, i) => ({
      chatId: `h-${i}`,
      name: `Search Black Friday tech deals ${i}`,
      folder: `/jobs/${i}`,
      status: 'active',
      hidden: true,
      snoozed: false,
      job: i % 4 !== 0,
      chatStatus: 'idle',
      lastUpdated: NOW - (i + 1) * 60_000,
    })),
  ];

  test('the roster lists every active chat and only counts the 7,000 hidden ones', async () => {
    const roster = openChatsRoster(account(20, 7_000), NOW);
    expect(roster.length).toBeLessThan(6_000);
    expect(roster).toContain('ACTIVE CHATS (19)');
    expect(roster).toContain('"Chat 19"');
    expect(roster).not.toContain('Chat 1"');
    expect(roster).not.toContain('Passport');
    expect(roster).not.toContain('Black Friday');
    expect(roster).toContain(
      'Also 1 snoozed and 7000 hidden chats. Use list_open_chats (hidden true for the hidden ones) or find_chats to look them up.',
    );
  });

  test('the roster is never cut: all 299 active chats are listed', () => {
    const roster = openChatsRoster(account(300, 5), NOW);
    expect(roster).toContain('ACTIVE CHATS (299)');
    expect(roster).toContain('"Chat 299"');
    expect(roster).not.toMatch(/more active chats/);
    expect(roster).toMatch(/\nAlso 1 snoozed and 5 hidden chats\./);
  });

  test('the start roster is built from the server list and leaves the Manager out', async () => {
    const { tools } = makeLookup(undefined, async () => [
      ...account(2, 3),
      {
        chatId: MANAGER_CHAT_ID,
        name: 'Manager',
        folder: '/m',
        status: 'active',
        hidden: false,
        snoozed: false,
        job: false,
      },
    ]);
    const roster = await tools.openChatsRoster(CALLER);
    expect(roster).not.toContain(MANAGER_CHAT_ID);
    expect(roster).toContain('Also 1 snoozed and 3 hidden chats.');
  });

  test('an empty find_chats is the visible open chats first, then how to page the rest', async () => {
    const { tools } = makeLookup(undefined, async () => account(50, 7_000));
    const out = await tools.findChats('', CALLER);
    expect(out).toContain('"Chat 0"');
    expect(out).not.toContain('Black Friday');
    expect(out).toContain('Open chats 1-40 of 49, active chats first');
    expect(out).toContain('offset 40');
    expect(out).toContain(
      'Also 1 snoozed and 7000 hidden open chats: call find_chats with scope all, or list_open_chats (hidden true for the hidden ones) to page them.',
    );
  });

  test('list_open_chats leaves hidden chats out unless asked, paged, with a filter for jobs', async () => {
    const { tools } = makeLookup(undefined, async () => account(20, 300));
    const walk = async (filter: { hidden?: boolean; jobs?: boolean }): Promise<string[]> => {
      const seen: string[] = [];
      let offset = 0;
      for (;;) {
        const page = await tools.listOpenChats(CALLER, offset, 100, filter);
        seen.push(...page.split('\n').filter((l) => l.startsWith('"')));
        const next = /offset (\d+)\.$/.exec(page);
        if (!next) break;
        offset = Number(next[1]);
      }
      return seen;
    };
    expect(await walk({})).toHaveLength(20);
    expect(await walk({ hidden: true })).toHaveLength(300);
    expect(await walk({ hidden: false })).toHaveLength(20);
    expect(await walk({ hidden: true, jobs: true })).toHaveLength(225);
    expect(await walk({ hidden: true, jobs: false })).toHaveLength(75);
    expect(await walk({ jobs: true })).toHaveLength(0);
  });

  test('an empty find_chats with scope all pages the visible and the hidden chats apart', async () => {
    const { tools } = makeLookup(undefined, async () => account(50, 300));
    const out = await tools.findChats('', CALLER, 'all');
    expect(out).toMatch(/Active chats:[\s\S]*Hidden chats:/);
    expect(out).toContain('Open chats 1-40 of 50');
    expect(out).toContain('call list_open_chats with offset 40.');
    expect(out).toContain('Open chats 1-40 of 300');
    expect(out).toContain('call list_open_chats with hidden true, offset 40.');
  });

  test('a server that cannot be read fails the roster loudly', async () => {
    const down = makeLookup(undefined, async () => {
      throw new Error('the server link is offline');
    });
    await expect(down.tools.openChatsRoster(CALLER)).rejects.toThrow('offline');
  });
});

describe('chat_status', () => {
  test('status, goal, open to-dos and the last messages, read from the server', async () => {
    const { tools, peekChat: peek } = makeLookup();
    const out = await tools.chatStatus('garden', CALLER);
    expect(peek).toHaveBeenCalledWith('c-garden', CALLER);
    expect(out).toContain('Where it stands: Drafting the planting plan');
    expect(out).toContain('Goal: A plan for spring');
    expect(out).toContain('Still to do: order seeds; measure beds');
    expect(out).toContain('[01:37 UTC, 9 min ago] User: what should go in the north bed?');
    expect(out).toContain('Chat "Seed orders": the peas have arrived');
    // Not today: the day comes with the time.
    expect(out).toContain('[Friday 7 September 23:46 UTC, 26 h ago]');
  });

  test('chat_status keeps every message and to-do whole, however many and however long', async () => {
    const long = 'word '.repeat(400).trim();
    const peek = vi.fn(async () => ({
      goalSet: goalSetView(
        applyGoalInput(
          null,
          goalSetOf(Array.from({ length: 10 }, (_, i) => ({ text: `todo ${i}` }))),
          NOW,
        ),
        false,
        false,
      ),
      lastMessages: Array.from({ length: 7 }, (_, i) => ({
        role: 'assistant',
        sender: { kind: 'agent' },
        content: `m${i} ${long}`,
        ts: NOW - 60_000,
      })),
    }));
    const tools = createChatLookup({
      now: () => NOW,
      listChats: async () => CHATS,
      chatsUnasked: async () => CHATS,
      peekChat: peek,
    });
    const out = await tools.chatStatus('garden', CALLER);
    expect(out).toContain('todo 8');
    for (let i = 0; i < 7; i++) expect(out).toContain(`Agent: m${i} ${long}`);
    expect(out).not.toContain('…');
  });

  test('the start roster reuses a fresh list read and refreshes once it is stale', async () => {
    let clock = NOW;
    const list = vi.fn(async () => OPEN_CHATS);
    const tools = createChatLookup({
      now: () => clock,
      listChats: async () => CHATS,
      chatsUnasked: list,
      peekChat: vi.fn(),
    });
    await tools.openChatsRoster(CALLER);
    await tools.openChatsRoster(CALLER);
    expect(list).toHaveBeenCalledTimes(1);
    clock += 31_000;
    await tools.openChatsRoster(CALLER);
    expect(list).toHaveBeenCalledTimes(2);
  });

  test('find_chats lists every match, not the first few', async () => {
    const many = Array.from({ length: 15 }, (_, i) => ({
      chatId: `x-${i}`,
      name: `Invoice run ${i}`,
      folder: '/x',
      status: 'active',
      hidden: false,
      snoozed: false,
      job: false,
      chatStatus: 'idle',
      lastUpdated: NOW - i * 60_000,
    })) as ChatEntry[];
    const { tools } = makeLookup(
      async () => many,
      async () => many,
    );
    const out = await tools.findChats('invoice', CALLER);
    expect(out.match(/Invoice run \d+ = x-\d+/g)).toHaveLength(15);
  });

  test('the chat line and every message line carry a time', async () => {
    const { tools } = makeLookup();
    const out = await tools.chatStatus('garden', CALLER);
    expect(out.split('\n')[0]).toContain('last active 01:41 UTC, 5 min ago');
    for (const line of out.split('\n').filter((l) => /^\[?.*(User|Agent):/.test(l))) {
      expect(line).toMatch(/^\[[^\]]*\d\d:\d\d UTC, [^\]]*\] (User|Agent): /);
    }
  });

  test('a chat on another host reads the same: its last messages come from the server', async () => {
    const { tools, peekChat: peek } = makeLookup();
    const out = await tools.chatStatus('c-remote', CALLER);
    expect(peek).toHaveBeenCalledWith('c-remote', CALLER);
    expect(out).toContain('"Laptop build"');
    expect(out).toContain('Agent: Ferns and hostas do well in shade.');
    expect(out).not.toMatch(/another (computer|host)/);
  });

  test('a server that cannot be read is an error, not a shorter answer', async () => {
    const tools = createChatLookup({
      listChats: async () => CHATS,
      chatsUnasked: async () => CHATS,
      peekChat: async () => {
        throw new Error('the link to the Patch server is down');
      },
    });
    await expect(tools.chatStatus('garden', CALLER)).rejects.toThrow(
      'link to the Patch server is down',
    );
  });

  test('a name that fits several chats asks which, naming them', async () => {
    const { tools } = makeLookup();
    const err = await tools.chatStatus('bus', CALLER).catch((e: Error) => e);
    expect(err).toBeInstanceOf(ChatLookupError);
    expect((err as Error).message).toContain('"Bus watcher"');
    expect((err as Error).message).toContain('"Bus timetable import"');
  });

  test('an exact name wins over a partial match', async () => {
    const { tools } = makeLookup();
    expect(await tools.chatStatus('Bus watcher', CALLER)).toContain(
      '"Bus watcher" (bus, active, idle',
    );
  });

  test('no match is a lookup error', async () => {
    const { tools } = makeLookup();
    await expect(tools.chatStatus('zebra', CALLER)).rejects.toBeInstanceOf(ChatLookupError);
  });
});

describe('resolveChat (a chat named on a call)', () => {
  const chats: ChatEntry[] = [
    { chatId: 'c1', name: 'Garden planning', folder: '/home/garden', status: 'active' },
    { chatId: 'c2', name: 'Garden shed', folder: '/home/shed', status: 'active' },
    { chatId: 'c3', name: 'Tax return', folder: '/home/tax', status: 'archived' },
    { chatId: MANAGER_CHAT_ID, name: 'Manager', folder: '/', status: 'active' },
  ];
  test('an id or an exact name wins; words must pick out one chat', () => {
    expect(resolveChat(chats, 'c2').chatId).toBe('c2');
    expect(resolveChat(chats, 'garden planning').chatId).toBe('c1');
    expect(resolveChat(chats, 'shed').chatId).toBe('c2');
  });
  test('none or several is a lookup error naming the choices', () => {
    expect(() => resolveChat(chats, 'garden')).toThrow(/Several chats match "garden"/);
    expect(() => resolveChat(chats, 'nothing here')).toThrow(/No chat matches/);
  });
  test('the Manager is a name from any other chat, but not from a call already on it', () => {
    expect(resolveChat(chats, 'manager', 'c1').chatId).toBe(MANAGER_CHAT_ID);
    expect(resolveChat(chats, 'manager').chatId).toBe(MANAGER_CHAT_ID);
    expect(() => resolveChat(chats, 'manager', MANAGER_CHAT_ID)).toThrow(/No chat matches/);
  });
  test('an archived chat is a name like any other', () => {
    expect(resolveChat(chats, 'tax').chatId).toBe('c3');
    expect(resolveChat(chats, 'c3').chatId).toBe('c3');
  });
  test('an active chat beats a hidden, snoozed or archived one of the same name', () => {
    const dup: ChatEntry[] = [
      {
        chatId: 'h',
        name: 'Invoices',
        folder: '/a',
        status: 'active',
        hidden: true,
        snoozed: false,
      },
      {
        chatId: 's',
        name: 'Invoices',
        folder: '/b',
        status: 'active',
        hidden: false,
        snoozed: true,
      },
      {
        chatId: 'x',
        name: 'Invoices',
        folder: '/c',
        status: 'archived',
        hidden: false,
        snoozed: false,
      },
      {
        chatId: 'a',
        name: 'Invoices',
        folder: '/d',
        status: 'active',
        hidden: false,
        snoozed: false,
      },
    ];
    expect(resolveChat(dup, 'invoices').chatId).toBe('a');
    expect(resolveChat(dup, 'inv').chatId).toBe('a');
    // With no active one, the choices are named with where they are kept.
    expect(() => resolveChat(dup.slice(0, 3), 'invoices')).toThrow(/\(hidden\).*\(snoozed\)/);
  });

  test('of several chats a name fits, the only one not archived is meant', () => {
    const withOld: ChatEntry[] = [
      ...chats,
      { chatId: 'c4', name: 'Tax return', folder: '/home/tax-2025', status: 'active' },
      { chatId: 'c5', name: 'Garden old', folder: '/home/garden-old', status: 'archived' },
    ];
    expect(resolveChat(withOld, 'tax return').chatId).toBe('c4');
    expect(resolveChat(withOld, 'tax').chatId).toBe('c4');
    // Two current ones still ask, and name the archived one as such.
    expect(() => resolveChat(withOld, 'garden')).toThrow(/"Garden old" \(archived\)/);
  });
});
