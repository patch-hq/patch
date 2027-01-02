import { describe, expect, it } from 'vitest';
import {
  editedGoal,
  goalInput,
  goalLineStates,
  goalLines,
  goalNote,
  goalWithStep,
  isOutline,
  parseGoalCommand,
  rebaseLines,
  removeLine,
  shiftLine,
  splitLine,
  tickLine,
  typeInLine,
  type GoalLine,
  type GoalLines,
  type GoalSetView,
  type GoalView,
} from '../src/index.js';

/** Lines written as an outline: two spaces a level; the id is the text. */
const outline = (text: string): GoalLine[] =>
  text.split('\n').map((line) => {
    const said = line.trimStart();
    return { id: said || 'blank', text: said, depth: (line.length - said.length) / 2 };
  });
const drawn = (lines: GoalLines): string =>
  lines.map((l) => `${'  '.repeat(l.depth)}${l.text}`).join('\n');
const ids = (): (() => string) => {
  let n = 0;
  return () => `n${++n}`;
};

const step = (id: string, over: Partial<GoalView> = {}): GoalView => ({
  id,
  title: id,
  instructions: '',
  items: [],
  judgeChatId: null,
  complete: false,
  ...over,
});
const goal = (goals: GoalView[], over: Partial<GoalSetView> = {}): GoalSetView => ({
  goals,
  current: 0,
  phase: 'working',
  lastCheck: null,
  startedAt: 1,
  ...over,
});
const LIST = outline('a\n  b\n    c\n  d\ne');

describe('lines and the request they make', () => {
  it('goes to a request and back unchanged, whatever its depth', () => {
    expect(drawn(goalLines(goalInput(LIST)))).toBe(drawn(LIST));
  });
  it('drops blank lines, keeps what was under them, and is null with nothing left', () => {
    expect(drawn(goalLines(goalInput(outline('a\n  \n    c\n\ne'))))).toBe('a\n  c\ne');
    expect(goalInput(outline(''))).toBeNull();
  });
  it('makes the first line a step however deep it sits', () => {
    expect(goalInput(outline('  a'))!.goals[0]!.title).toBe('a');
  });
  it('is an outline only when it says what an older host would drop', () => {
    expect(isOutline(goalInput(outline('a\n  b')))).toBe(false);
    expect(isOutline(goalInput(LIST))).toBe(true);
    expect(isOutline(goalInput(tickLine(outline('a'), 'a', true)))).toBe(true);
  });
});

describe('editing', () => {
  it('breaks a line in two, its second half first under it when it has lines of its own', () => {
    expect(drawn(splitLine(LIST, 'd', ['d1', 'd2'], ids()).lines)).toBe(
      'a\n  b\n    c\n  d1\n  d2\ne',
    );
    expect(drawn(splitLine(LIST, 'b', ['b', 'x'], ids()).lines)).toBe(
      'a\n  b\n    x\n    c\n  d\ne',
    );
  });
  it('opens a line above when broken before its first letter', () => {
    const { lines, focus } = splitLine(LIST, 'e', ['', 'e'], ids());
    expect(drawn(lines)).toBe('a\n  b\n    c\n  d\n\ne');
    expect(focus).toBe('e');
  });
  it('turns the breaks a phone keyboard typed into lines, and leaves one that was there', () => {
    const was = [{ id: 'a', text: 'one\ntwo', depth: 0 }];
    const typed = typeInLine(was, 'a', 'one\ntwo\nthree\nfour', ids());
    expect(typed.lines.map((l) => l.text)).toEqual(['one\ntwo', 'three', 'four']);
    expect(typed.focus).toBe('n2');
  });
  it('moves a line with what is under it, and not past its place', () => {
    expect(drawn(shiftLine(LIST, 'b', -1))).toBe('a\nb\n  c\n  d\ne');
    expect(drawn(shiftLine(LIST, 'e', 1))).toBe('a\n  b\n    c\n  d\n  e');
    expect(shiftLine(LIST, 'a', 1)).toBe(LIST);
    expect(shiftLine(LIST, 'a', -1)).toBe(LIST);
    expect(shiftLine(LIST, 'c', 1)).toBe(LIST);
  });
  it('takes a line out, keeps what was under it, and empties the last one', () => {
    const { lines, focus } = removeLine(LIST, 'b');
    expect(drawn(lines)).toBe('a\n  c\n  d\ne');
    expect(focus).toBe('a');
    expect(removeLine(outline('a'), 'a').lines).toEqual([{ id: 'a', text: '', depth: 0 }]);
  });
  it('ticks what is under a line, and unticks what it is under', () => {
    const ticked = tickLine(LIST, 'a', true);
    expect(ticked.map((l) => l.done)).toEqual([true, true, true, true, undefined]);
    expect(tickLine(ticked, 'c', false).map((l) => l.done)).toEqual([
      false,
      false,
      false,
      true,
      undefined,
    ]);
  });
});

describe('an edit carried onto a goal that moved', () => {
  it('keeps the edit, takes what the goal gained, and drops what it lost untouched', () => {
    const edited = LIST.map((l) => (l.id === 'e' ? { ...l, text: 'E' } : l));
    const now = outline('a\n  b\n  new\n  d\ne');
    expect(drawn(rebaseLines(LIST, now, edited))).toBe('a\n  b\n  new\n  d\nE');
  });
  it('keeps a changed line the goal lost', () => {
    const edited = LIST.map((l) => (l.id === 'e' ? { ...l, text: 'E' } : l));
    expect(drawn(rebaseLines(LIST, outline('a'), edited))).toBe('a\nE');
  });
});

describe('the goal with an edit made', () => {
  it('keeps what each line was, and works on the first step not done', () => {
    const set = goal([step('a', { complete: true }), step('b', { judgeChatId: 'j' })], {
      current: 1,
    });
    const next = editedGoal(set, goalWithStep(set, 'c', 'then c'), 9);
    expect(next.goals.map((g) => [g.title, g.complete, g.judgeChatId])).toEqual([
      ['a', true, null],
      ['b', false, 'j'],
      ['then c', false, null],
    ]);
    expect(next.current).toBe(1);
  });
  it('is complete once every step is ticked, and open again when one is added', () => {
    const done = editedGoal(goal([step('a')]), goalInput(tickLine(outline('a'), 'a', true))!, 9);
    expect(done).toMatchObject({ phase: 'complete', endedAt: 9, current: 1 });
    const again = editedGoal(done, goalWithStep(done, 'b', 'b'), 10);
    expect(again).toMatchObject({ phase: 'working', current: 1 });
    expect(again.endedAt).toBeUndefined();
  });
});

describe('what a goal shows', () => {
  it('marks done, the step being worked on, the line the agent is on, and the rest', () => {
    const items = [
      { id: 'b1', text: 'b1', mark: 'done' as const, note: '' },
      { id: 'b2', text: 'b2', mark: 'open' as const, note: '', doing: true as const },
    ];
    const set = goal([step('a', { complete: true }), step('b', { items }), step('c')], {
      current: 1,
    });
    expect([...goalLineStates(set)]).toEqual([
      ['a', 'done'],
      ['b', 'working'],
      ['b1', 'done'],
      ['b2', 'working'],
      ['c', 'todo'],
    ]);
  });
  it('marks every step a review covers', () => {
    const set = goal([step('a', { said: true }), step('b', { said: true }), step('c')], {
      current: 2,
      reviewing: true,
    });
    expect([...goalLineStates(set).values()]).toEqual(['reviewing', 'reviewing', 'reviewing']);
  });
  it('says what to change, with the review to open, until the agent moves on', () => {
    const lastCheck = { at: 1, result: 'not_complete' as const, message: 'No tests' };
    const set = goal([step('a', { judgeChatId: 'j' }), step('b')], { lastCheck });
    expect(goalNote(set)).toEqual({ label: 'Changes needed:', text: 'No tests', judgeChatId: 'j' });
    expect(goalNote({ ...set, reviewing: true })).toBeNull();
    expect(
      goalNote({ ...set, goals: [step('a', { said: true }), step('b')], current: 1 }),
    ).toBeNull();
  });
  it('says what it waits for, and when that is the person', () => {
    const set = goal([step('a')], {
      phase: 'waiting',
      lastCheck: { at: 1, result: 'waiting', message: 'the build' },
    });
    expect(goalNote(set)!.label).toBe('Waiting:');
    expect(goalNote({ ...set, waitingForYou: true })!.label).toBe('Waiting for you:');
  });
});

describe('/goal', () => {
  it('adds the text after it and sends the message without the command', () => {
    expect(parseGoalCommand('/goal ship it')).toEqual({ goal: 'ship it', message: 'ship it' });
    expect(parseGoalCommand('  /GOAL ship\nit ')).toEqual({
      goal: 'ship\nit',
      message: 'ship\nit',
    });
    expect(parseGoalCommand('Hello there /goal ship it')).toEqual({
      goal: 'ship it',
      message: 'Hello there ship it',
    });
  });
  it('clears with nothing after it, or a word for it', () => {
    for (const text of ['/goal', '/goal clear', '/goal OFF', '/goal stop'])
      expect(parseGoalCommand(text)).toEqual({ goal: null, message: '' });
    expect(parseGoalCommand('carry on /goal clear')).toEqual({ goal: null, message: 'carry on' });
  });
  it('is a word of its own or nothing', () => {
    for (const text of ['hello', '/goalpost', 'see docs/goal now'])
      expect(parseGoalCommand(text)).toBeNull();
  });
});
