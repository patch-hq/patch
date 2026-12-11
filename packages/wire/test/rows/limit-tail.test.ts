import { describe, expect, it } from 'vitest';
import { limitTailKeys } from '../../src/rows/index.js';

const entry = (key: string, kind: string, extra: object = {}) =>
  ({ kind: 'entry', key, entry: { kind, ...extra } }) as never;

describe('limitTailKeys', () => {
  it('takes the trailing error lines, but not older ones', () => {
    const rows = [
      entry('a', 'error'),
      entry('b', 'message'),
      entry('c', 'error'),
      entry('d', 'error'),
    ];
    expect([...limitTailKeys(rows)].sort()).toEqual(['c', 'd']);
  });

  it("leaves a turn's own failure drawn and looks past it", () => {
    const rows = [
      entry('a', 'message'),
      entry('b', 'error'),
      entry('c', 'error', { turnFailure: { code: 'turn_stopped' } }),
    ];
    expect([...limitTailKeys(rows)]).toEqual(['b']);
  });

  it('takes nothing when the last row is not an error', () => {
    expect(limitTailKeys([entry('a', 'error'), entry('b', 'message')]).size).toBe(0);
  });
});
