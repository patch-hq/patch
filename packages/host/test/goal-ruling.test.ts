import { describe, expect, it } from 'vitest';
import type { GoalSetInput } from '@patch/wire';
import { applyRuling, type Ruled, type Ruling } from '../src/chat/goalRuling.js';
import { applyGoalInput, type StoredGoalSet } from '../src/chat/goalSet.js';

const set = (...goals: GoalSetInput['goals']): StoredGoalSet =>
  applyGoalInput(
    null,
    { goals, strictness: 'review', checkInEvery: null, remindEvery: null },
    1,
    0,
  );
const list = (id: string, ...items: string[]): GoalSetInput['goals'][number] => ({
  id,
  kind: 'checklist',
  text: id,
  items: items.map((text, i) => ({ id: `${id}${i}`, text })),
});
const rule = (s: StoredGoalSet, r: Partial<Ruling> & Pick<Ruling, 'items'>): Ruled => {
  const out = applyRuling(s, { reason: 'next', needsYou: [], ...r }, 10);
  if ('error' in out) throw new Error(out.error);
  return out;
};
const mark = (id: string, m: 'open' | 'done' | 'needs_you') => ({
  id,
  mark: m,
  note: `${id} ${m}`,
});

describe('a ruling on a checklist goal', () => {
  const s = set(list('a', 'one', 'two'), list('b', 'three'));

  it('is met when every item is done, and moves on to the next goal', () => {
    const r = rule(s, { items: [mark('a0', 'done'), mark('a1', 'done')] });
    expect(r.outcome).toEqual({ kind: 'met' });
    expect(r.set).toMatchObject({ current: 1, outcome: null, stalled: 0, asks: 0 });
    expect(r.set.goals[0]!.outcome).toBe('met');
  });

  it('ends the set when the last goal is met', () => {
    const last = rule(rule(s, { items: [mark('a0', 'done'), mark('a1', 'done')] }).set, {
      items: [mark('b0', 'done')],
    });
    expect(last.set).toMatchObject({ outcome: 'met', current: 2, endedAt: 10 });
  });

  it('continues while work is left, keeping the marks it was given', () => {
    const r = rule(s, { items: [mark('a0', 'done')] });
    expect(r.outcome).toEqual({ kind: 'continue' });
    expect(r.set.goals[0]!.items.map((i) => i.mark)).toEqual(['done', 'open']);
    expect(r.set.checks).toBe(1);
  });

  it('needs you for any needs_you item, with the judge lines, or the item notes when it gave none', () => {
    const given = rule(s, { items: [mark('a1', 'needs_you')], needsYou: ['Pick a colour'] });
    expect(given.outcome).toEqual({ kind: 'needs_you', lines: ['Pick a colour'] });
    const derived = rule(s, { items: [mark('a1', 'needs_you')] });
    expect(derived.outcome).toEqual({ kind: 'needs_you', lines: ['a1 needs_you'] });
  });

  it('is impossible when the judge says so, and leaves later goals unstarted', () => {
    const r = rule(s, { items: [mark('a0', 'open')], impossible: 'no such API' });
    expect(r.outcome).toEqual({ kind: 'impossible', reason: 'no such API' });
    expect(r.set).toMatchObject({ outcome: 'impossible', current: 2 });
    expect(r.set.goals[1]!.outcome).toBeNull();
  });

  it('asks the agent, remembering the question, until three have been asked', () => {
    const asked = rule(s, { items: [mark('a0', 'open')], ask: 'did you run it?' });
    expect(asked.outcome).toEqual({ kind: 'ask', question: 'did you run it?' });
    expect(asked.set).toMatchObject({ ask: 'did you run it?', asks: 1 });
    const answered = rule(asked.set, { items: [mark('a0', 'done')] });
    expect(answered.answered).toBe('did you run it?');
    expect(answered.set.ask).toBeNull();
    const capped = rule({ ...s, asks: 3 }, { items: [mark('a0', 'open')], ask: 'again?' });
    expect(capped.outcome).toEqual({ kind: 'continue' });
  });

  it('rejects a ruling that names an item the goal does not have', () => {
    expect(applyRuling(s, { items: [mark('zz', 'done')], reason: 'x', needsYou: [] }, 10)).toEqual({
      error: 'the ruling names an item that is not on the goal: zz',
    });
  });
});

describe('a ruling on a prose goal', () => {
  const s = set({ id: 'p', kind: 'prose', text: 'Ship it', items: [] });

  it('builds the judges own checklist and title on its first ruling', () => {
    const r = rule(s, {
      title: 'Shipping',
      items: [
        { text: 'build', mark: 'done', note: 'ok' },
        { text: 'deploy', mark: 'open', note: 'not yet' },
      ],
    });
    expect(r.set.goals[0]).toMatchObject({ title: 'Shipping' });
    expect(r.set.goals[0]!.items.map((i) => [i.text, i.source, i.mark])).toEqual([
      ['build', 'judge', 'done'],
      ['deploy', 'judge', 'open'],
    ]);
  });

  it('needs a checklist before it can be met', () => {
    expect(applyRuling(s, { items: [], reason: 'x', needsYou: [] }, 1)).toEqual({
      error: 'the ruling has no items',
    });
  });
});

describe('the stall', () => {
  const s = set(list('a', 'one'));

  it('asks the user once three rulings in a row change no mark, naming what is open', () => {
    let current = rule(s, { items: [mark('a0', 'open')] });
    expect(current.set.stalled).toBe(1);
    current = rule(current.set, { items: [mark('a0', 'open')] });
    expect(current.set.stalled).toBe(2);
    current = rule(current.set, { items: [mark('a0', 'open')] });
    expect(current.outcome).toEqual({ kind: 'stalled', lines: ['one'] });
    expect(current.set.stalled).toBe(0);
  });

  it('starts counting again when a mark changes', () => {
    const two = set(list('a', 'one', 'two'));
    const first = rule(two, { items: [mark('a0', 'open')] });
    const second = rule(first.set, { items: [mark('a0', 'open')] });
    const moved = rule(second.set, { items: [mark('a0', 'done')] });
    expect(moved.set.stalled).toBe(0);
  });
});

describe('a check-in', () => {
  it('resets the count and the time, and a ruling without one counts toward the next', () => {
    const s = set(list('a', 'one'));
    const plain = rule(s, { items: [mark('a0', 'open')] });
    expect(plain.set.sinceCheckIn).toBe(1);
    const checked = rule(plain.set, {
      items: [mark('a0', 'open')],
      onTrack: 'on_track',
      onTrackReason: 'fine',
    });
    expect(checked.set).toMatchObject({ sinceCheckIn: 0, lastCheckInAt: 10 });
  });
});
