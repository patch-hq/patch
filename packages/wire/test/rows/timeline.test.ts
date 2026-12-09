import { describe, expect, it } from 'vitest';
import { rowsFromTimeline, type FlatEntry, type Row } from '../../src/rows/index.js';

const msg = (seq: number, role: 'user' | 'assistant' = 'assistant'): FlatEntry => ({
  seq,
  kind: 'message',
  role,
  content: `m${seq}`,
});
const call = (seq: number, callId: string, tool = 'Bash'): FlatEntry => ({
  seq,
  kind: 'tool_call',
  tool,
  callId,
  toolArgs: {},
});
const result = (seq: number, callId: string): FlatEntry => ({
  seq,
  kind: 'tool_result',
  callId,
  toolResult: 'ok',
});
const ctx = { handoffs: {}, turnEnds: [] };
const draw = (tl: FlatEntry[], prev: readonly Row<never>[] = []) =>
  rowsFromTimeline(tl, prev as never, ctx);

describe('rowsFromTimeline', () => {
  it('draws a result whose call is not loaded as a row of its own', () => {
    const rows = draw([msg(5), result(6, 'gone'), msg(7)]);
    expect(rows.map((r) => r.kind === 'entry' && r.entry.kind)).toEqual([
      'message',
      'tool_result',
      'message',
    ]);
  });

  it('keeps every key when an older page is prepended', () => {
    const held = [
      msg(10, 'user'),
      call(11, 'a'),
      call(12, 'b'),
      result(13, 'a'),
      result(14, 'b'),
      msg(15),
    ];
    const before = draw(held);
    const after = draw([msg(1, 'user'), msg(2), ...held], before as never);
    expect(after.slice(2).map((r) => r.key)).toEqual(before.map((r) => r.key));
    after.slice(2).forEach((row, i) => expect(row).toBe(before[i]));
  });

  it('keeps a run its key when the older page holds its first calls', () => {
    const held = [call(11, 'c'), call(12, 'd'), result(13, 'c')];
    const before = draw(held);
    const after = draw([call(9, 'a'), call(10, 'b'), ...held], before as never);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ kind: 'toolRun', key: before[0]!.key });
  });

  it('keeps a sent turn its key once the log commits it', () => {
    const sent: FlatEntry = { ...msg(2 ** 40, 'user'), key: 'L', localId: 'L' };
    const committed: FlatEntry = { ...msg(7, 'user'), key: 'L' };
    expect(draw([sent])[0]!.key).toBe('L');
    expect(draw([committed])[0]!.key).toBe('L');
  });

  it('draws a stop line after the entry it ended on', () => {
    const rows = rowsFromTimeline([msg(1, 'user'), msg(2), msg(3, 'user')], [], {
      handoffs: {},
      turnEnds: [{ turnId: 't', cause: 'stopped', stoppedBy: 'user', anchor: { seq: 2 } }],
    });
    expect(rows.map((r) => r.key)).toEqual(['m1', 'm2', 'turn-end-t', 'm3']);
  });
});
