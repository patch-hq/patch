import { describe, expect, it } from 'vitest';
import type { SystemLine } from '../../src/index.js';
import { describeLine, type DescribableLine, type LineFormat } from '../../src/rows/index.js';

const fmt: LineFormat = {
  clock: (ms) => `t${ms}`,
  reset: (ms) => `r${ms}`,
  approval: (mode) => mode.toUpperCase(),
};

const d = (line: DescribableLine) => describeLine(line, fmt);

/** The words every surface shows for each line, copied from design/system-lines. */
const COPY: [
  DescribableLine,
  { icon: string; label: string; detail?: string; tone?: string; body?: boolean },
][] = [
  [
    { type: 'compaction', trigger: 'auto', preTokens: 182000, postTokens: 31000 },
    { icon: 'compact', label: 'Conversation compacted', detail: '182k → 31k tokens', body: true },
  ],
  [
    { type: 'approval_mode', mode: 'acceptEdits', automatic: true },
    { icon: 'shield', label: 'Approval mode set to ACCEPTEDITS', detail: 'by Claude Code' },
  ],
  [
    { type: 'host_offline', hostName: 'mac', from: 1, to: 2 },
    { icon: 'unplug', label: 'mac was offline', detail: 't1–t2' },
  ],
  [
    { type: 'goal', kind: 'started', index: 0, title: 'Ship it', done: 0, total: 3, told: 'Do it' },
    { icon: 'target', label: 'Goal started', detail: 'Ship it', body: true },
  ],
  [
    { type: 'goal', kind: 'checked', index: 0, title: 'Ship it', done: 1, total: 3 },
    { icon: 'target', label: 'Goal checked', detail: '1 of 3 done' },
  ],
  [
    { type: 'goal', kind: 'checked', index: 0, title: 'Ship it', done: 0, total: 0 },
    { icon: 'target', label: 'Goal checked' },
  ],
  [
    {
      type: 'goal',
      kind: 'checked',
      index: 0,
      title: 'Ship it',
      done: 1,
      total: 3,
      ask: { question: 'Is it deployed?', answer: null },
    },
    { icon: 'target', label: 'Goal checked', detail: '1 of 3 done', body: true },
  ],
  [
    { type: 'goal', kind: 'started', index: 1, title: 'Ship it', done: 0, total: 0, goals: 3 },
    { icon: 'target', label: 'Goal 2 of 3', detail: 'Ship it' },
  ],
  [
    { type: 'goal', kind: 'met', index: 1, title: 'Ship it', done: 2, total: 2, goals: 3 },
    { icon: 'target', label: 'Goal 2 of 3 complete', detail: 'Ship it', tone: 'ok' },
  ],
  [
    {
      type: 'goal',
      kind: 'met',
      index: 2,
      title: 'Ship it',
      done: 0,
      total: 0,
      goals: 3,
      last: { goals: 3, elapsedMs: 1000 },
    },
    { icon: 'target', label: 'All goals complete', detail: 'Ship it', tone: 'ok' },
  ],
  [
    {
      type: 'goal',
      kind: 'checked',
      index: 0,
      title: 'Ship it',
      done: 1,
      total: 3,
      verdict: 'not_complete',
      message: 'The deploy is missing.',
    },
    { icon: 'target', label: 'Not complete', tone: 'warn', body: true },
  ],
  [
    {
      type: 'goal',
      kind: 'checked',
      index: 0,
      title: 'Ship it',
      done: 0,
      total: 0,
      verdict: 'waiting',
      message: 'the build',
    },
    { icon: 'target', label: 'Waiting', body: true },
  ],
  [
    {
      type: 'goal',
      kind: 'checked',
      index: 0,
      title: 'Ship it',
      done: 0,
      total: 0,
      verdict: 'failed',
    },
    { icon: 'target', label: 'Check failed', tone: 'bad', body: true },
  ],
  [
    { type: 'goal', kind: 'met', index: 0, title: 'Ship it', done: 3, total: 3 },
    { icon: 'target', label: 'Goal met', detail: 'Ship it', tone: 'ok' },
  ],
  [
    { type: 'goal', kind: 'met', index: 0, title: '', done: 0, total: 0, reason: 'ok' },
    { icon: 'target', label: 'Goal met', tone: 'ok', body: true },
  ],
  [
    {
      type: 'goal',
      kind: 'impossible',
      index: 1,
      title: 'Ship it',
      done: 1,
      total: 3,
      reason: 'No access',
    },
    { icon: 'target', label: 'Goal impossible', detail: 'Ship it', tone: 'bad', body: true },
  ],
  [
    { type: 'trigger', source: 'goal', step: 'continue', detail: 'why', body: 'b' },
    { icon: 'target', label: 'Goal not met', detail: 'why', tone: 'warn', body: true },
  ],
  [
    { type: 'goal_appeal', result: 'rejected', reason: 'no' },
    { icon: 'target', label: 'Appeal rejected', tone: 'bad', body: true },
  ],
  [
    { type: 'goal_appeal', result: 'appealed', reason: 'x' },
    { icon: 'target', label: 'Goal ruling appealed', body: true },
  ],
  [
    { type: 'trigger', source: 'goal', detail: 'the tests still fail', body: 'b' },
    {
      icon: 'target',
      label: 'Goal not met',
      detail: 'the tests still fail',
      tone: 'warn',
      body: true,
    },
  ],
  [
    { type: 'trigger', source: 'hook', detail: 'lint', body: 'b' },
    { icon: 'zap', label: 'Blocked by hook', detail: 'lint', body: true },
  ],
  [
    { type: 'trigger', source: 'wake', detail: 'check the deploy finished', body: 'b' },
    { icon: 'clock', label: 'Scheduled wake', detail: 'check the deploy finished', body: true },
  ],
  [
    { type: 'call', text: 'Call ended · 4:12' },
    { icon: 'phone', label: 'Call ended · 4:12' },
  ],
  [{ type: 'session_gone' }, { icon: 'link', label: 'Session expired on the provider' }],
  [
    { type: 'linked_chat', chatId: 'c' },
    { icon: 'link', label: 'Continued in a linked chat' },
  ],
  [
    { type: 'account_switch', from: 'a', to: 'b', until: 5 },
    { icon: 'swap', label: 'Switched from a to b', detail: 'a is out until r5' },
  ],
  [
    { type: 'account_switch', from: 'a', to: 'b' },
    { icon: 'swap', label: 'Switched from a to b', detail: 'a is out of credit' },
  ],
  [
    {
      type: 'background_task',
      task: 'command',
      description: 'npm test',
      status: 'failed',
      exitCode: 2,
    },
    { icon: 'terminal', label: 'npm test', detail: 'command · failed · exit 2', tone: 'bad' },
  ],
  [
    { type: 'agent_returned', title: 'Scout', id: 'a', reply: 'found' },
    { icon: 'return', label: 'Agent returned', detail: 'Scout', body: true },
  ],
  [
    { type: 'note', label: 'Reminder', text: 'x' },
    { icon: 'note', label: 'Reminder', body: true },
  ],
  [
    { type: 'notice', text: 'Cleared' },
    { icon: 'info', label: 'Cleared' },
  ],
];

describe('describeLine', () => {
  it.each(COPY)('%j', (line, want) => {
    const view = d(line);
    expect(view).toMatchObject({
      icon: want.icon,
      label: want.label,
      tone: want.tone ?? 'neutral',
      ...(want.detail !== undefined ? { detail: want.detail } : {}),
    });
    if (want.detail === undefined) expect(view).not.toHaveProperty('detail');
    expect(view.body !== undefined).toBe(want.body === true);
  });

  it('draws a line of an unknown type as a plain note', () => {
    expect(d({ type: 'from_the_future' } as unknown as DescribableLine)).toEqual({
      icon: 'note',
      label: 'from_the_future',
      tone: 'neutral',
    });
  });

  it('clips a long detail to one line', () => {
    const view = d({ type: 'trigger', source: 'wake', detail: `a\n${'b'.repeat(200)}`, body: 'x' });
    expect(view.detail!.length).toBeLessThanOrEqual(80);
    expect(view.detail).not.toContain('\n');
  });

  it('lists a compaction’s figures in its body', () => {
    const line: SystemLine = { type: 'compaction', trigger: 'manual', preTokens: 2000 };
    expect(d(line as DescribableLine).body).toEqual({
      format: 'figures',
      rows: [
        ['Trigger', 'Manual'],
        ['Before', '2,000 tokens'],
      ],
    });
  });

  it.each([
    { type: 'goal', kind: 'from_a_newer_host', index: 0, title: '', done: 0, total: 0 },
    { type: 'trigger', source: 'from_a_newer_host', body: 'x' },
    { type: 'trigger', source: 'goal', step: 'from_a_newer_host', body: 'x' },
    { type: 'goal_appeal', result: 'from_a_newer_host', reason: '' },
  ])('says so, rather than returning nothing, for %j', (line) => {
    const view = d(line as unknown as DescribableLine);
    expect(view.icon).toBe('info');
    expect(view.label).toContain('Unrecognised');
  });
});

it('a goal check waiting on the user says so; one waiting on anything else does not', () => {
  const line = {
    type: 'goal',
    kind: 'checked',
    index: 0,
    title: 'Ship it',
    done: 0,
    total: 0,
    verdict: 'waiting',
    message: 'Install the app',
  } as const;
  const format = { time: String, date: String } as never;
  expect(describeLine({ ...line, needsUser: true }, format).label).toBe('Needs you');
  expect(describeLine(line, format).label).toBe('Waiting');
});
