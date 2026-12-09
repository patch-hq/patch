import { describe, it, expect } from 'vitest';
import { hasLiveRunning } from '../lib/running.js';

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
  it('reports live work only for items that have not ended', () => {
    expect(hasLiveRunning({ c: { items: [item('agent', true)] } }, 'c')).toBe(false);
    expect(hasLiveRunning({ c: { items: [item('agent', true), item('watch')] } }, 'c')).toBe(true);
    expect(hasLiveRunning({}, 'c')).toBe(false);
  });
});
