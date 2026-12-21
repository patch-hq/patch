import { describe, expect, it } from 'vitest';
import type { GoalPhase, GoalSetView } from '../src/goals.js';
import {
  describeChatStatus,
  goalStateWord,
  type ArtifactRef,
  liveItemOf,
  liveKindCount,
  type ChatStatusInput,
  type LiveItem,
  type LiveKind,
} from '../src/chat-status.js';

const NOW = Date.UTC(2026, 11, 11, 12, 0);

const goalSet = (
  titles: string[],
  over: { phase?: GoalPhase; current?: number } = {},
): GoalSetView => ({
  goals: titles.map((text, i) => ({
    id: `g${i}`,
    kind: 'prose',
    text,
    title: null,
    items: [],
    outcome: null,
  })),
  strictness: 'review',
  checkInEvery: null,
  remindEvery: null,
  current: over.current ?? 0,
  phase: over.phase ?? 'working',
  checks: 0,
  startedAt: NOW,
});

const base: ChatStatusInput = {
  status: 'active',
  snoozedUntil: null,
  goalSet: null,
  todos: [],
  reminder: null,
  pendingWake: null,
  jobId: null,
  running: [],
  artifacts: [],
};

const describe_ = (over: Partial<ChatStatusInput> = {}) =>
  describeChatStatus({ ...base, ...over }, NOW);
const about = (over: Partial<ChatStatusInput>) => describe_(over).about;
const kinds = (over: Partial<ChatStatusInput>) => about(over).map((e) => e.kind);

const live = (
  kind: LiveKind,
  id: string,
  startedAt = 1,
  endedAt?: number,
  status?: LiveItem['status'],
): LiveItem => ({
  id,
  kind,
  label: `${kind} ${id}`,
  startedAt,
  ...(endedAt === undefined ? {} : { endedAt }),
  ...(status === undefined ? {} : { status }),
});
const agent = (id: string, startedAt?: number, endedAt?: number, status?: LiveItem['status']) =>
  live('agent', id, startedAt, endedAt, status);
const watch = (id: string, startedAt?: number): LiveItem => live('watch', id, startedAt);
const artifacts = (n: number): ArtifactRef[] =>
  Array.from({ length: n }, (_, i) => ({
    artifactId: `a${n - i}`,
    title: `Page ${n - i}`,
    path: `${n - i}.html`,
    url: `/u/${n - i}`,
    seq: n - i,
    at: 0,
  }));

describe('describeChatStatus', () => {
  it('says nothing about a chat with nothing to say', () => {
    expect(describe_()).toEqual({ goal: null, background: [], items: [], agents: [], about: [] });
  });

  it('describes each fact on its own', () => {
    expect(describe_({ goalSet: goalSet(['Ship it', 'Then this', 'And this']) }).goal).toEqual({
      text: 'Ship it',
      count: '1 of 3',
      warn: false,
    });
    expect(
      about({
        todos: [
          { text: 'one', status: 'completed' },
          { text: 'two', status: 'pending' },
          { text: 'three', status: 'in_progress' },
        ],
      }),
    ).toEqual([{ kind: 'tasks', text: 'three', count: '1/3' }]);
    expect(about({ todos: [{ text: 'one', status: 'completed' }] })[0]!.text).toBe(
      'All tasks done',
    );
    expect(about({ reminder: 'Drink water' })[0]).toMatchObject({ text: 'Drink water' });
    expect(about({ reminder: '  ' })).toEqual([]);
    expect(about({ pendingWake: { message: 'Check CI' } })[0]).toMatchObject({
      kind: 'wake',
      text: 'Check CI',
      warn: false,
    });
    expect(about({ parentChatId: 'p', parentName: 'Planner' })[0]!.text).toBe(
      'Started by "Planner" chat',
    );
    expect(about({ parentChatId: 'p' })[0]!.text).toBe('Started by another chat');
    expect(about({ jobId: 'j', jobName: 'Nightly' })[0]!.text).toBe('Run by "Nightly" job');
    expect(about({ jobId: 'j' })[0]!.text).toBe('Run by a job');
  });

  it('warns on a wake held by a usage limit', () => {
    const e = about({
      pendingWake: { message: 'Check CI' },
      chatStatus: { state: 'paused', since: NOW, reason: 'session', resetsAt: NOW + 1000 },
    });
    expect(e[0]!.warn).toBe(true);
  });

  it('warns on a goal that is paused or needs the person', () => {
    expect(describe_({ goalSet: goalSet(['g'], { phase: 'paused' }) }).goal!.warn).toBe(true);
    expect(describe_({ goalSet: goalSet(['g'], { phase: 'needs_you' }) }).goal!.warn).toBe(true);
    expect(describe_({ goalSet: goalSet(['g'], { phase: 'waiting' }) }).goal!.warn).toBe(false);
  });

  it('shows archived, hidden and snoozed states, hidden only while active', () => {
    expect(kinds({ status: 'archived' })).toEqual(['archived']);
    expect(kinds({ status: 'archived', hidden: true })).toEqual(['archived']);
    expect(kinds({ hidden: true })).toEqual(['hidden']);
    expect(kinds({ snoozedUntil: NOW + 60_000 })).toEqual(['snoozed']);
    expect(about({ snoozedUntil: NOW + 60_000 })[0]!.text).toMatch(/^Snoozed until /);
    expect(kinds({ snoozedUntil: NOW - 1 })).toEqual([]);
  });

  it('lists what the chat is about in a fixed order whatever the input order', () => {
    expect(
      kinds({
        status: 'archived',
        hidden: true,
        snoozedUntil: NOW + 1,
        todos: [{ text: 't', status: 'pending' }],
        reminder: 'r',
        pendingWake: { message: 'w' },
        parentChatId: 'p',
        jobId: 'j',
      }),
    ).toEqual(['tasks', 'reminder', 'wake', 'parent', 'job', 'archived', 'snoozed']);
  });
});

describe('background', () => {
  it('lists watches, processes, browser, screens and ticks by kind, newest first within a kind', () => {
    const running = [
      live('tick', 't'),
      live('browser', 'b'),
      live('process', 'p'),
      watch('old', 1),
      watch('new', 9),
    ];
    expect(describe_({ running }).background.map((i) => i.id)).toEqual([
      'new',
      'old',
      'p',
      'b',
      't',
    ]);
  });

  it('leaves out agents and ended items', () => {
    const running = [agent('a'), watch('w'), live('watch', 'done', 1, 3)];
    expect(describe_({ running }).background.map((i) => i.id)).toEqual(['w']);
  });

  it('handles 1000 watches', () => {
    const running = Array.from({ length: 1000 }, (_, i) => watch(`w${i}`, i));
    expect(describe_({ running }).background).toHaveLength(1000);
  });
});

describe('agents', () => {
  it('names each agent by its chat id and label', () => {
    expect(describe_({ running: [agent('a')] }).agents).toEqual([
      { id: 'a', label: 'agent a', state: 'working' },
    ]);
  });

  it('reads the state from the running list: awaiting permission is waiting, paused is paused', () => {
    const running = [
      agent('p', 3, undefined, 'paused'),
      agent('w', 2, undefined, 'awaiting-permission'),
      agent('r', 1, undefined, 'running'),
    ];
    expect(describe_({ running }).agents.map((a) => a.state)).toEqual([
      'waiting',
      'working',
      'paused',
    ]);
  });

  it('puts agents waiting on the person first, then the newest first', () => {
    const running = [
      agent('old', 1),
      agent('new', 9),
      agent('asks', 2, undefined, 'awaiting-permission'),
      agent('mid', 4),
    ];
    expect(describe_({ running }).agents.map((a) => a.id)).toEqual(['asks', 'new', 'mid', 'old']);
  });

  it('leaves out ended agents', () => {
    expect(describe_({ running: [agent('a'), agent('b', 1, 3)] }).agents.map((a) => a.id)).toEqual([
      'a',
    ]);
  });

  it('keeps an agent and a watch that share an item id apart', () => {
    const view = describe_({ running: [agent('x'), watch('x')] });
    expect([view.agents.length, view.background.length]).toEqual([1, 1]);
  });

  it('handles 1000 agents', () => {
    const running = Array.from({ length: 1000 }, (_, i) =>
      agent(`a${i}`, i, undefined, i % 10 === 0 ? 'awaiting-permission' : 'running'),
    );
    const { agents } = describe_({ running });
    expect(agents).toHaveLength(1000);
    expect(agents.slice(0, 100).every((a) => a.state === 'waiting')).toBe(true);
  });

  it('names a process by its command and keeps the item as the list had it', () => {
    const item = {
      kind: 'process',
      id: 'p1',
      label: 'node',
      command: 'node server.js',
      pid: 7,
      status: 'running',
      startedAt: 4,
      canStop: true,
    } as const;
    expect(liveItemOf(item)).toEqual({
      id: 'p1',
      kind: 'process',
      label: 'node server.js',
      status: 'running',
      startedAt: 4,
      endedAt: undefined,
    });
  });
});

describe('liveKindCount', () => {
  it.each([
    ['agent', 3, '3 agents'],
    ['watch', 2, '2 watches'],
    ['process', 2, '2 processes'],
    ['agent', 1, '1 agent'],
  ] as const)('%s x%i is "%s"', (kind, n, text) => {
    expect(liveKindCount(kind, n)).toBe(text);
  });
});

describe('items', () => {
  it('carries every artifact and pad as given, newest first', () => {
    const pad = {
      artifactId: 'pad1',
      title: 'Pad',
      path: '',
      url: '',
      ref: { kind: 'pad' as const, padId: 'p1' },
      seq: 99,
      at: 0,
    };
    const items = describe_({ artifacts: [pad, ...artifacts(200)] }).items;
    expect(items).toHaveLength(201);
    expect(items[0]!.ref).toEqual({ kind: 'pad', padId: 'p1' });
    expect(items[1]!.artifactId).toBe('a200');
  });
});

describe('goalStateWord', () => {
  const word = (phase: GoalPhase, status: 'active' | 'archived' = 'active') =>
    goalStateWord({ status, goalSet: goalSet(['g'], { phase }) });

  it('is the set phase', () => {
    expect(word('working')).toBe('Working');
    expect(word('needs_you')).toBe('Needs you');
    expect(word('waiting')).toBe('Waiting');
    expect(word('paused')).toBe('Paused');
    expect(word('met')).toBe('Met');
    expect(word('impossible')).toBe('Impossible');
  });
  it('is Paused when archived while the goal is open', () => {
    expect(word('needs_you', 'archived')).toBe('Paused');
    expect(word('waiting', 'archived')).toBe('Paused');
  });
  it('keeps a finished goal’s outcome when archived', () => {
    expect(word('met', 'archived')).toBe('Met');
  });
  it('refuses a chat with no goal', () => {
    expect(() => goalStateWord({ status: 'active', goalSet: null })).toThrow();
  });
});
