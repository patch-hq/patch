import { describe, expect, it } from 'vitest';
import { buildSequences } from '../model/sequences.js';
import { follows, makeJob } from '@patch/client/testing';

describe('buildSequences', () => {
  it('reads a chain off follows triggers, in order', () => {
    const jobs = [
      follows('c', 'b', { createdAt: 3 }),
      makeJob({ id: 'a' }),
      follows('b', 'a', { createdAt: 2 }),
    ];
    const { sequences, broken, membership } = buildSequences(jobs);
    expect(sequences).toHaveLength(1);
    expect(sequences[0]?.head.id).toBe('a');
    expect(sequences[0]?.steps.map((s) => [s.job.id, s.number, s.depth])).toEqual([
      ['b', 1, 1],
      ['c', 2, 2],
    ]);
    expect(broken.size).toBe(0);
    expect(membership.get('c')).toMatchObject({ number: 2, on: 'success' });
    expect(membership.get('a')).toMatchObject({ number: 0, on: null });
  });

  it('reads the condition of each step', () => {
    const j = [
      makeJob({ id: 'a' }),
      makeJob({ id: 'b', trigger: { type: 'follows', jobId: 'a', on: 'any' } }),
    ];
    expect(buildSequences(j).sequences[0]?.steps[0]?.on).toBe('any');
  });

  it('keeps branches as children ordered by age, depth-first', () => {
    const jobs = [
      makeJob({ id: 'a' }),
      follows('late', 'a', { createdAt: 9 }),
      follows('early', 'a', { createdAt: 2 }),
      follows('deep', 'early', { createdAt: 5 }),
    ];
    const steps = buildSequences(jobs).sequences[0]?.steps.map((s) => s.job.id);
    expect(steps).toEqual(['early', 'deep', 'late']);
  });

  it('leaves jobs that nobody follows out of every sequence', () => {
    const { sequences, membership } = buildSequences([makeJob({ id: 'solo' })]);
    expect(sequences).toEqual([]);
    expect(membership.size).toBe(0);
  });

  it('flags a missing target and what hangs off it', () => {
    const { broken, sequences } = buildSequences([follows('b', 'gone'), follows('c', 'b')]);
    expect(sequences).toEqual([]);
    expect(broken.get('b')).toBe('missing-target');
    expect(broken.get('c')).toBe('missing-target');
  });

  it('flags a cycle, a self-follow, and a tail off a cycle', () => {
    const { broken } = buildSequences([
      follows('a', 'b'),
      follows('b', 'a'),
      follows('tail', 'a'),
      follows('me', 'me'),
    ]);
    expect(broken.get('a')).toBe('cycle');
    expect(broken.get('b')).toBe('cycle');
    expect(broken.get('tail')).toBe('cycle');
    expect(broken.get('me')).toBe('cycle');
  });

  it('stays linear on a thousand-job chain and a thousand-job cycle', () => {
    const chain = [makeJob({ id: 'j0' })];
    for (let i = 1; i < 1000; i++) chain.push(follows(`j${i}`, `j${i - 1}`, { createdAt: i }));
    const cyc = Array.from({ length: 1000 }, (_, i) => follows(`c${i}`, `c${(i + 1) % 1000}`));
    const t = performance.now();
    const set = buildSequences([...chain, ...cyc]);
    expect(performance.now() - t).toBeLessThan(500);
    expect(set.sequences[0]?.steps).toHaveLength(999);
    expect(set.broken.size).toBe(1000);
  });
});
