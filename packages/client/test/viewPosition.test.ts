import { describe, expect, it } from 'vitest';
import { positionTarget, samePosition } from '../src/index.js';

describe('samePosition', () => {
  it('is the same page, id and seq', () => {
    expect(samePosition({ page: 'chat', id: 'a', seq: 3 }, { page: 'chat', id: 'a', seq: 3 })).toBe(
      true,
    );
    expect(samePosition({ page: 'chat', id: 'a', seq: 3 }, { page: 'chat', id: 'a', seq: 4 })).toBe(
      false,
    );
    expect(samePosition({ page: 'jobs' }, { page: 'chat', id: 'a' })).toBe(false);
  });

  it('is never the same as nothing', () => {
    expect(samePosition(null, null)).toBe(false);
    expect(samePosition({ page: 'jobs' }, null)).toBe(false);
  });
});

describe('positionTarget', () => {
  it('keeps where, drops who and when', () => {
    const remote = { page: 'chat' as const, id: 'a', seq: 2, surfaceId: 's', updatedAt: 9 };
    expect(positionTarget(remote)).toEqual({ page: 'chat', id: 'a', seq: 2 });
    expect(positionTarget({ page: 'jobs' })).toEqual({ page: 'jobs' });
  });
});
