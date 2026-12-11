import { describe, expect, it } from 'vitest';
import type { RunningItem } from '../src/events.js';
import {
  ARTIFACT_CHIP_LIMIT,
  STATUS_ORDER,
  describeChatStatus,
  goalStateWord,
  overflowCount,
  type ArtifactRef,
  type ChatStatusInput,
} from '../src/chat-status.js';

const NOW = Date.UTC(2026, 11, 11, 12, 0);

const base: ChatStatusInput = {
  status: 'active',
  snoozedUntil: null,
  goal: null,
  todos: [],
  reminder: null,
  pendingWake: null,
  jobId: null,
  running: [],
  artifacts: [],
};

const describe_ = (over: Partial<ChatStatusInput> = {}) =>
  describeChatStatus({ ...base, ...over }, NOW);
const kinds = (over: Partial<ChatStatusInput>) => describe_(over).map((e) => e.kind);

const agent = (id: string, endedAt?: number): RunningItem => ({
  kind: 'agent',
  id,
  label: id,
  status: endedAt === undefined ? 'running' : 'done',
  startedAt: 1,
  canStop: endedAt === undefined,
  ...(endedAt === undefined ? {} : { endedAt }),
});
const watch = (id: string): RunningItem => ({
  kind: 'watch',
  id,
  label: id,
  status: 'running',
  startedAt: 1,
  canStop: true,
  command: 'sleep 1',
  outputFile: '/tmp/o',
});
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
    expect(describe_()).toEqual([]);
  });

  it('describes each fact on its own', () => {
    expect(describe_({ goal: 'Ship it', goalQueue: ['Then this', 'And this'] })).toEqual([
      { id: 'goal', kind: 'goal', text: 'Ship it · 2 to follow', warn: false, chip: true },
    ]);
    expect(
      describe_({
        todos: [
          { text: 'one', status: 'completed' },
          { text: 'two', status: 'pending' },
          { text: 'three', status: 'in_progress' },
        ],
      }),
    ).toEqual([{ id: 'tasks', kind: 'tasks', text: 'three', count: '1/3', chip: true }]);
    expect(describe_({ todos: [{ text: 'one', status: 'completed' }] })[0]!.text).toBe(
      'All tasks done',
    );
    expect(describe_({ reminder: 'Drink water' })[0]).toMatchObject({ text: 'Drink water' });
    expect(describe_({ reminder: '  ' })).toEqual([]);
    expect(describe_({ pendingWake: { message: 'Check CI' } })[0]).toMatchObject({
      kind: 'wake',
      text: 'Check CI',
      warn: false,
    });
    expect(describe_({ parentChatId: 'p', parentName: 'Planner' })[0]!.text).toBe(
      'Started by "Planner" chat',
    );
    expect(describe_({ parentChatId: 'p' })[0]!.text).toBe('Started by another chat');
    expect(describe_({ jobId: 'j', jobName: 'Nightly' })[0]!.text).toBe('Run by "Nightly" job');
    expect(describe_({ jobId: 'j' })[0]!.text).toBe('Run by a job');
  });

  it('warns on a wake held by a usage limit', () => {
    const e = describe_({
      pendingWake: { message: 'Check CI' },
      chatStatus: { state: 'paused', since: NOW, reason: 'session', resetsAt: NOW + 1000 },
    });
    expect(e[0]!.warn).toBe(true);
  });

  it('warns on a goal the person stopped', () => {
    const stopped = { state: 'idle', lastEnd: { cause: 'stopped' } } as never;
    expect(describe_({ goal: 'g', chatStatus: stopped })[0]!.warn).toBe(true);
  });

  it('shows archived, hidden and snoozed states, hidden only while active', () => {
    expect(kinds({ status: 'archived' })).toEqual(['archived']);
    expect(kinds({ status: 'archived', hidden: true })).toEqual(['archived']);
    expect(kinds({ hidden: true })).toEqual(['hidden']);
    expect(kinds({ snoozedUntil: NOW + 60_000 })).toEqual(['snoozed']);
    expect(describe_({ snoozedUntil: NOW + 60_000 })[0]!.text).toMatch(/^Snoozed until /);
    expect(kinds({ snoozedUntil: NOW - 1 })).toEqual([]);
  });

  it('lists everything in STATUS_ORDER whatever the input order', () => {
    const all = describe_({
      status: 'archived',
      hidden: true,
      snoozedUntil: NOW + 1,
      goal: 'g',
      todos: [{ text: 't', status: 'pending' }],
      reminder: 'r',
      pendingWake: { message: 'w' },
      parentChatId: 'p',
      jobId: 'j',
      running: [agent('x')],
      artifacts: artifacts(2),
    });
    expect(all.map((e) => e.kind)).toEqual([
      'agents',
      'goal',
      'tasks',
      'artifact',
      'artifact',
      'reminder',
      'wake',
      'parent',
      'job',
      'archived',
      'snoozed',
    ]);
    expect(new Set(all.map((e) => e.id)).size).toBe(all.length);
    expect(STATUS_ORDER.indexOf('agents')).toBeLessThan(STATUS_ORDER.indexOf('goal'));
  });
});

describe('agents entry', () => {
  it('counts live items only', () => {
    const e = describe_({ running: [agent('a'), agent('b'), agent('c', 5)] });
    expect(e).toEqual([{ id: 'agents', kind: 'agents', text: '2 agents', count: '2', chip: true }]);
  });

  it('uses the singular for one agent', () => {
    expect(describe_({ running: [agent('a')] })[0]!.text).toBe('1 agent');
  });

  it('says "running" when anything live is not an agent', () => {
    const e = describe_({ running: [agent('a'), watch('w')] })[0]!;
    expect(e.text).toBe('2 running');
    expect(e.count).toBe('2');
  });

  it('counts sources outside the host list in the same single entry', () => {
    const e = describe_({ running: [agent('a'), { kind: 'browser' }, { kind: 'job' }] });
    expect(e).toEqual([
      { id: 'agents', kind: 'agents', text: '3 running', count: '3', chip: true },
    ]);
    expect(describe_({ running: [{ kind: 'job' }] })[0]!.text).toBe('1 running');
  });

  it('ignores an ended non-agent, and has no entry when nothing is live', () => {
    expect(describe_({ running: [agent('a'), { ...watch('w'), endedAt: 3 }] })[0]!.text).toBe(
      '1 agent',
    );
    expect(describe_({ running: [agent('a', 3)] })).toEqual([]);
  });

  it('handles 100 agents', () => {
    const running = Array.from({ length: 100 }, (_, i) => agent(`a${i}`));
    expect(describe_({ running })[0]).toMatchObject({ text: '100 agents', count: '100' });
  });
});

describe('artifact entries', () => {
  it.each([
    [0, 0, 0],
    [1, 1, 0],
    [5, 5, 0],
    [6, 5, 1],
    [200, 5, 195],
  ])('%i artifacts: %i chips, %i overflow', (n, chips, overflow) => {
    const e = describe_({ artifacts: artifacts(n) });
    expect(e).toHaveLength(n);
    expect(e.filter((x) => x.chip)).toHaveLength(chips);
    expect(overflowCount(e)).toBe(overflow);
    expect(ARTIFACT_CHIP_LIMIT).toBe(5);
  });

  it('keeps the given newest-first order and gives the chips to the newest', () => {
    const e = describe_({ artifacts: artifacts(8) });
    expect(e.map((x) => x.text)).toEqual([8, 7, 6, 5, 4, 3, 2, 1].map((n) => `Page ${n}`));
    expect(e.slice(0, 5).every((x) => x.chip)).toBe(true);
    expect(e.slice(5).some((x) => x.chip)).toBe(false);
    expect(e[0]!.id).toBe('a8');
  });
});

describe('goalStateWord', () => {
  const word = (over: Partial<Parameters<typeof goalStateWord>[0]>) =>
    goalStateWord({ status: 'active', ...over });
  const stopped = { state: 'idle', lastEnd: { cause: 'stopped' } } as never;

  it('is Working by default', () => {
    expect(word({})).toBe('Working');
    expect(word({ goalProgress: {} })).toBe('Working');
  });
  it('is Needs you when blocked on the person', () => {
    expect(word({ goalProgress: { waitingOnUser: true } })).toBe('Needs you');
  });
  it('is Waiting when waiting on others', () => {
    expect(word({ goalProgress: { waitingOnOthers: true } })).toBe('Waiting');
  });
  it('is Paused when stopped, including by a legacy host flag', () => {
    expect(word({ chatStatus: stopped })).toBe('Paused');
    expect(word({ goalProgress: { pausedByStop: true } })).toBe('Paused');
  });
  it('is Paused when archived, whatever the evaluator said', () => {
    expect(word({ status: 'archived', goalProgress: { waitingOnUser: true } })).toBe('Paused');
    expect(word({ status: 'archived', goalProgress: { waitingOnOthers: true } })).toBe('Paused');
  });
  it('prefers Paused over Waiting for a stopped chat, but Needs you over Paused', () => {
    expect(word({ chatStatus: stopped, goalProgress: { waitingOnOthers: true } })).toBe('Paused');
    expect(word({ chatStatus: stopped, goalProgress: { waitingOnUser: true } })).toBe('Needs you');
  });
});
