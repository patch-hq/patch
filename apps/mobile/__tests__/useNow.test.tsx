import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderRN } from './testUtils/render';
import { useNow } from '../src/lib/useNow';

function Clock({ out }: { out: number[] }): null {
  out.push(useNow());
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
});
afterEach(() => vi.useRealTimers());

describe('useNow', () => {
  it('ticks once a second while mounted and stops when the last user unmounts', () => {
    const seen: number[] = [];
    const r = renderRN(<Clock out={seen} />);
    expect(seen.at(-1)).toBe(1_000_000);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(seen.at(-1)).toBe(1_003_000);
    act(() => r.unmount());
    expect(vi.getTimerCount()).toBe(0);
  });
});
