import { describe, it, expect } from 'vitest';
import { countSummary, hasLiveRunning, shortSpan, watchTailCommand } from '../lib/running.js';

const item = (kind: 'agent' | 'watch' | 'process', ended = false): never =>
  ({
    kind,
    id: kind,
    label: kind,
    status: 'running',
    startedAt: 0,
    canStop: true,
    ...(ended ? { endedAt: 1 } : {}),
  }) as never;

describe('running helpers', () => {
  it('counts live items by kind, singular and plural', () => {
    expect(countSummary([item('agent'), item('agent'), item('watch')])).toBe('2 agents, 1 task');
  });

  it('spans in the largest whole unit', () => {
    expect([shortSpan(40_000), shortSpan(7 * 60_000), shortSpan(2 * 3_600_000)]).toEqual([
      '40s',
      '7m',
      '2h',
    ]);
  });

  it('quotes the tail path for the shell', () => {
    expect(watchTailCommand("/a b/it's.out")).toBe(`tail -n 200 -f '/a b/it'\\''s.out'`);
  });

  it('reports live work only for items that have not ended', () => {
    expect(hasLiveRunning({ c: { items: [item('agent', true)] } }, 'c')).toBe(false);
    expect(hasLiveRunning({ c: { items: [item('agent', true), item('watch')] } }, 'c')).toBe(true);
    expect(hasLiveRunning({}, 'c')).toBe(false);
  });
});
