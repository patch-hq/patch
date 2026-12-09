import { describe, expect, it } from 'vitest';
import {
  applyEvents,
  compactionFigures,
  editEntry,
  editTimeline,
  entriesOf,
  noteTurnEnds,
  parkLocal,
  rowsOf,
  rowsStateOf,
  type Entry,
} from '../../src/rows/index.js';
import { answered, call, permission, reply, result, user } from './events.js';
import { FACTS, build, keys, kinds } from './harness.js';

const sent = (localId: string, content: string): Entry => ({
  key: localId,
  seq: -1,
  rank: -1,
  kind: 'message',
  role: 'user',
  content,
  localId,
});

describe('a send the surface makes', () => {
  it('waits below the log, and takes its place when the host echoes it', () => {
    const { state } = build([user(1), reply(2)]);
    const parked = parkLocal(state, sent('L1', 'next'));
    expect(keys(parked)).toEqual(['m1', 'm2', 'L1']);
    const applied = applyEvents(
      parked,
      [{ ...user(3, 'next'), localId: 'L1' } as never, reply(4)],
      FACTS,
    );
    expect(applied.problems).toEqual([]);
    expect(keys(applied.state)).toEqual(['m1', 'm2', 'L1', 'm4']);
  });

  it('is edited and removed by its key', () => {
    const parked = parkLocal(build([user(1)]).state, sent('L1', 'draft'));
    const edited = editEntry(parked, 'L1', (e) => ({ ...e, content: 'changed' }));
    expect(rowsOf(edited).at(-1)).toMatchObject({ entry: { content: 'changed' } });
    const unchanged = editEntry(edited, 'gone', () => null);
    expect(keys(editEntry(unchanged, 'L1', () => null))).toEqual(['m1']);
  });
});

describe('turn ends a history page states', () => {
  it('draw after the entry at their seq, once per turn', () => {
    const { state } = build([user(1), reply(2), user(3)]);
    const noted = noteTurnEnds(state, [
      { turnId: 't1', cause: 'stopped', stoppedBy: 'user', seq: 2 },
      { turnId: 't1', cause: 'stopped', stoppedBy: 'user', seq: 2 },
      { turnId: 't2', cause: 'completed', seq: 3 },
    ]);
    expect(kinds(noted)).toEqual(['entry', 'entry', 'turnEnd', 'entry']);
  });
});

describe('the flat timeline a surface holds', () => {
  it('gives back the state it was made from, and the same rows from an adopted copy', () => {
    const { state } = build([user(1), call(2, 'a'), result(3, 'a'), reply(4)]);
    const flat = entriesOf(state);
    expect(rowsStateOf(flat)).toBe(state);
    const fixture = flat.map(({ key: _k, rank: _r, attempt: _a, ...rest }) => rest);
    expect(keys(rowsStateOf(fixture))).toEqual(keys(state));
  });

  it('is edited through the rows, and the edit is the new timeline', () => {
    const flat = entriesOf(build([user(1)]).state);
    const next = editTimeline(flat, (s) => parkLocal(s, sent('L1', 'x')));
    expect(next.map((e) => e.key)).toEqual(['m1', 'L1']);
    expect(rowsStateOf(next).tail).toHaveLength(1);
  });

  it('draws a result with no call of its own as its own row', () => {
    const fixture = [{ seq: 1, kind: 'tool_result' as const, tool: 'Bash', toolResult: {} }];
    expect(kinds(rowsStateOf(fixture))).toEqual(['entry']);
  });
});

describe('a question card covers the call that asked it', () => {
  it('unless the call came back with a result and the card was not approved', () => {
    const asked = [permission(1, 'p', 'AskUserQuestion'), call(2, 'q', 'AskUserQuestion', {})];
    expect(keys(build(asked).state)).toEqual(['pp']);
    const denied = build(asked, [result(3, 'q', 'AskUserQuestion')]);
    expect(keys(denied.state)).toEqual(['pp', 'tq']);
    const approved = build(asked, [answered('p'), result(3, 'q', 'AskUserQuestion')]);
    expect(keys(approved.state)).toEqual(['pp']);
  });
});

describe('compactionFigures', () => {
  it('lists what the host measured and nothing it did not', () => {
    expect(compactionFigures({ trigger: 'auto', preTokens: 1200 })).toEqual([
      ['Trigger', 'Automatic'],
      ['Before', '1,200 tokens'],
    ]);
    expect(
      compactionFigures({ trigger: 'manual', preTokens: 10, postTokens: 5, durationMs: 1500 }),
    ).toEqual([
      ['Trigger', 'Manual'],
      ['Before', '10 tokens'],
      ['After', '5 tokens'],
      ['Took', '1.5s'],
    ]);
  });
});
