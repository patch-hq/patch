import { describe, expect, it } from 'vitest';
import {
  activeNote,
  countSummary,
  formatRunElapsed,
  isLive,
  shortSpan,
  watchTailCommand,
  type RunningItem,
} from '../src/index.js';

const item = (kind: RunningItem['kind'], endedAt?: number): RunningItem =>
  ({
    kind,
    id: kind,
    label: kind,
    status: 'running',
    startedAt: 0,
    canStop: true,
    endedAt,
  }) as never;

describe('running helpers', () => {
  it('counts items by kind, singular and plural', () => {
    expect(countSummary([item('agent'), item('agent'), item('watch')])).toBe('2 agents, 1 task');
  });

  it('is live until it has an end time', () => {
    expect(isLive(item('agent'))).toBe(true);
    expect(isLive(item('agent', 1))).toBe(false);
  });

  it('spans in the largest whole unit', () => {
    expect([shortSpan(40_000), shortSpan(7 * 60_000), shortSpan(2 * 3_600_000)]).toEqual([
      '40s',
      '7m',
      '2h',
    ]);
  });

  it('formats elapsed time as a clock', () => {
    expect(formatRunElapsed(0, 45_000)).toBe('45s');
    expect(formatRunElapsed(0, 3 * 60_000 + 4_000)).toBe('3m 04s');
    expect(formatRunElapsed(0, 62 * 60_000)).toBe('1h 02m');
    expect(formatRunElapsed(10_000, 0)).toBe('0s');
  });

  it('notes how long an agent has been quiet', () => {
    expect(activeNote(4_999)).toBe('active now');
    expect(activeNote(3 * 60_000)).toBe('active 3m ago');
  });

  it('quotes the tail path for the shell', () => {
    expect(watchTailCommand("/a b/it's.out")).toBe(`tail -n 200 -f '/a b/it'\\''s.out'`);
  });
});
