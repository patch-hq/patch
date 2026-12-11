import { describe, expect, it } from 'vitest';
import { attemptPager, liveAttemptSelection } from '../src/rows/attempts.js';

interface TestEntry {
  seq: number;
  attempts?: { seq: number; error?: string }[];
}

const user = (seq: number, attempts?: { seq: number; error?: string }[]): TestEntry => ({
  seq,
  ...(attempts ? { attempts } : {}),
});
const reply = (seq: number): TestEntry => ({ seq });

describe('liveAttemptSelection', () => {
  const sel = (idx: number, lastSeq: number) => new Map([[2, { idx, lastSeq }]]);

  it('keeps a page while the newest attempt is the one it was made against', () => {
    const tl = [user(2, [{ seq: 2 }, { seq: 7 }]), reply(3), reply(8)];
    expect(liveAttemptSelection(tl, sel(0, 7)).get(2)).toBe(0);
  });

  it('drops the page when the pending retry is echoed as a real attempt', () => {
    const pending = Number.MAX_SAFE_INTEGER;
    const before = [user(2, [{ seq: 2 }, { seq: pending }]), reply(3)];
    expect(liveAttemptSelection(before, sel(0, pending)).get(2)).toBe(0);
    const after = [user(2, [{ seq: 2 }, { seq: 7 }]), reply(3), reply(8)];
    expect(liveAttemptSelection(after, sel(0, pending)).has(2)).toBe(false);
  });

  it('drops the page when a further retry starts', () => {
    const tl = [user(2, [{ seq: 2 }, { seq: 7 }, { seq: 12 }]), reply(3), reply(8), reply(13)];
    expect(liveAttemptSelection(tl, sel(0, 7)).has(2)).toBe(false);
  });
});

describe('attemptPager', () => {
  const attempts = [{ seq: 1 }, { seq: 4 }, { seq: 7 }] as never;

  it('is absent for a turn with nothing to page to', () => {
    expect(attemptPager({ attempts, pageable: false }, undefined)).toBeNull();
    expect(attemptPager({ pageable: true }, undefined)).toBeNull();
  });

  it('rests on the newest attempt, and carries its seq', () => {
    expect(attemptPager({ attempts, pageable: true }, undefined)).toEqual({
      index: 2,
      count: 3,
      lastSeq: 7,
    });
  });

  it('shows the attempt chosen, held within the attempts there are', () => {
    expect(attemptPager({ attempts, pageable: true }, 0)?.index).toBe(0);
    expect(attemptPager({ attempts, pageable: true }, 9)?.index).toBe(2);
  });
});
