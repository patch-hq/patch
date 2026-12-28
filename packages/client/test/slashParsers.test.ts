// The composer's built-in slash commands: parsing, and matching `/model` and
// `/loop --at` against what the user typed.

import { describe, it, expect } from 'vitest';
import {
  parseClearCommand,
  parseGoalCommand,
  parseReminderCommand,
  parseLoopCommand,
  parseModelCommand,
  matchModel,
  resolveStartAt,
} from '../src/index.js';
import type { ModelOption } from '../src/index.js';

// What every command with text after it shares: the command word is matched
// case-insensitively and whole, the text keeps its own case, and a bare command
// is still a command with nothing after it.
const texted = [
  {
    word: 'goal',
    parse: parseGoalCommand,
    isCommand: (r: ReturnType<typeof parseGoalCommand>) => r.isGoal,
    text: (r: ReturnType<typeof parseGoalCommand>) => r.goal,
    args: 'Keep the Casing',
    glued: '/goalie save the shot',
  },
  {
    word: 'remind',
    parse: parseReminderCommand,
    isCommand: (r: ReturnType<typeof parseReminderCommand>) => r.isReminder,
    text: (r: ReturnType<typeof parseReminderCommand>) => r.reminder,
    args: 'Keep the Casing',
    glued: '/reminders list them',
  },
  {
    word: 'loop',
    parse: parseLoopCommand,
    isCommand: (r: ReturnType<typeof parseLoopCommand>) => r.isLoop,
    text: (r: ReturnType<typeof parseLoopCommand>) => r.message,
    args: '10m Keep the Casing',
    glued: '/loopback 5m x',
  },
  {
    word: 'model',
    parse: parseModelCommand,
    isCommand: (r: ReturnType<typeof parseModelCommand>) => r.isModel,
    text: (r: ReturnType<typeof parseModelCommand>) => r.query,
    args: 'Keep the Casing',
    glued: '/modeling opus',
  },
] as const;

describe.each(texted)('/$word', (c) => {
  const parse = c.parse as (m: string) => never;
  const isCommand = c.isCommand as (r: never) => boolean;
  const text = c.text as (r: never) => string | null;

  it('matches the command word in any case, ignores surrounding whitespace, keeps the text', () => {
    const r = parse(`  /${c.word.toUpperCase()}   ${c.args}  `);
    expect(isCommand(r)).toBe(true);
    expect(text(r)).toBe('Keep the Casing');
  });

  it('is a command with nothing after it when bare', () => {
    const r = parse(`/${c.word}   `);
    expect(isCommand(r)).toBe(true);
    expect(text(r)).toBeNull();
  });

  it('does not match ordinary text, a lookalike word or another command', () => {
    for (const message of [`let us ${c.word} this out`, c.glued, '/plan the week']) {
      expect(isCommand(parse(message))).toBe(false);
    }
  });
});

describe('/clear', () => {
  it('accepts only the bare command, in any case and with whitespace around it', () => {
    for (const m of ['/clear', '/CLEAR', '/cLeAr', '  /clear  ', '\t/clear\n']) {
      expect(parseClearCommand(m)).toBe(true);
    }
  });

  it('refuses arguments, partial words, other commands and text before it', () => {
    for (const m of [
      '/clear foo',
      '',
      '/clea',
      '/clearance',
      '/remind me',
      'clear',
      'hello /clear',
    ]) {
      expect(parseClearCommand(m)).toBe(false);
    }
  });
});

describe('/goal', () => {
  it('returns the trimmed goal, which is also the message to send', () => {
    expect(parseGoalCommand('/goal Ship the release by Friday')).toEqual({
      isGoal: true,
      goal: 'Ship the release by Friday',
      message: 'Ship the release by Friday',
    });
  });

  it('reads clear and its synonyms as a clear, never as a goal named "clear"', () => {
    for (const w of ['clear', 'CLEAR', 'off', 'none', 'cancel', 'remove', 'stop']) {
      expect(parseGoalCommand(`/goal ${w}`)).toEqual({ isGoal: true, goal: null, message: '' });
    }
    expect(parseGoalCommand('please stop /goal clear')).toEqual({
      isGoal: true,
      goal: null,
      message: 'please stop',
    });
  });

  it('still sets a goal when the clear word is only part of longer text', () => {
    expect(parseGoalCommand('/goal clear the backlog')).toEqual({
      isGoal: true,
      goal: 'clear the backlog',
      message: 'clear the backlog',
    });
  });

  it('matches /goal anywhere as its own word: text before stays in the message', () => {
    expect(parseGoalCommand('please fix the build /goal all tests pass')).toEqual({
      isGoal: true,
      goal: 'all tests pass',
      message: 'please fix the build all tests pass',
    });
    expect(parseGoalCommand('carry on /goal')).toEqual({
      isGoal: true,
      goal: null,
      message: 'carry on',
    });
    expect(parseGoalCommand('see src/goal files').isGoal).toBe(false);
  });
});

describe('/remind', () => {
  it('returns the trimmed reminder with no cadence', () => {
    expect(parseReminderCommand('/remind Do not touch the prod database')).toEqual({
      isReminder: true,
      reminder: 'Do not touch the prod database',
      every: null,
    });
  });

  it('reads a cadence, and refuses one with no text', () => {
    expect(parseReminderCommand('/remind every 10 turns Hold the line')).toEqual({
      isReminder: true,
      reminder: 'Hold the line',
      every: { unit: 'turns', n: 10 },
    });
    expect(parseReminderCommand('/remind every 5 turns').error).toMatch(/needs text/);
  });
});

describe('/loop', () => {
  it('returns the interval and message, unparsed', () => {
    expect(parseLoopCommand('/loop 1h30m   nag me about the deploy   ')).toEqual({
      isLoop: true,
      every: '1h30m',
      message: 'nag me about the deploy',
    });
  });

  it('leaves an interval with no message incomplete rather than guessing one', () => {
    expect(parseLoopCommand('/loop 5m   ')).toEqual({ isLoop: true, every: '5m', message: null });
  });

  it('cancels when bare', () => {
    expect(parseLoopCommand('/loop')).toEqual({ isLoop: true, every: null, message: null });
  });

  it('reads --in and --at ahead of the message', () => {
    expect(parseLoopCommand('/loop 5m --in 1h check build')).toEqual({
      isLoop: true,
      every: '5m',
      message: 'check build',
      startIn: '1h',
    });
    expect(parseLoopCommand('/loop 1d --at 09:30 standup')).toEqual({
      isLoop: true,
      every: '1d',
      message: 'standup',
      startAt: '09:30',
    });
  });

  it('resolves HH:MM to the next local occurrence and refuses bad times', () => {
    const now = new Date(2026, 11, 1, 10, 0, 0);
    expect(new Date(resolveStartAt('11:15', now)!).getTime()).toBe(
      new Date(2026, 11, 1, 11, 15).getTime(),
    );
    expect(new Date(resolveStartAt('09:00', now)!).getTime()).toBe(
      new Date(2026, 11, 2, 9, 0).getTime(),
    );
    expect(resolveStartAt('25:00', now)).toBeNull();
    expect(resolveStartAt('nonsense', now)).toBeNull();
  });

  it('takes any date the clock can parse and refuses anything else', () => {
    expect(resolveStartAt('2026-09-11T10:00:00Z')).toBe('2026-09-11T10:00:00.000Z');
    expect(resolveStartAt('whenever')).toBeNull();
  });
});

describe('/model', () => {
  it('returns the trimmed query', () => {
    expect(parseModelCommand('/model opus')).toEqual({ isModel: true, query: 'opus' });
  });

  describe('matchModel', () => {
    const models: readonly ModelOption[] = [
      { id: 'claude-opus-5-5', label: 'Opus 5.5' },
      { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
      { id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5' },
    ];

    it('matches an exact id or label, case-insensitively', () => {
      expect(matchModel('CLAUDE-SONNET-5-5', models)).toEqual({
        status: 'found',
        modelId: 'claude-sonnet-5-5',
      });
      expect(matchModel('opus 5.5', models)).toEqual({
        status: 'found',
        modelId: 'claude-opus-5-5',
      });
    });

    it('matches a unique substring of an id or label', () => {
      expect(matchModel('haiku', models)).toEqual({
        status: 'found',
        modelId: 'claude-haiku-4-5-20251001',
      });
    });

    it('is ambiguous when a substring matches more than one entry', () => {
      expect(matchModel('5.5', models)).toEqual({
        status: 'ambiguous',
        candidates: ['Opus 5.5', 'Sonnet 5.5'],
      });
    });

    it('is not_found when nothing matches', () => {
      expect(matchModel('gpt-nonexistent', models)).toEqual({ status: 'not_found' });
    });

    it('prefers an exact match over a substring match that would otherwise be ambiguous', () => {
      const withPrefix: readonly ModelOption[] = [
        { id: 'opus', label: 'Opus' },
        { id: 'opus-legacy', label: 'Opus Legacy' },
      ];
      expect(matchModel('opus', withPrefix)).toEqual({ status: 'found', modelId: 'opus' });
    });
  });
});
