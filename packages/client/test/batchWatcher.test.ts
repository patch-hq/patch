import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BATCH_POLL_MS, useBatchStore, useBatchWatcher } from '../src/index.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const refresh = vi.fn();
const Probe = (): null => {
  useBatchWatcher();
  return null;
};

beforeEach(() => {
  vi.useFakeTimers();
  refresh.mockReset().mockResolvedValue(undefined);
  useBatchStore.setState({ refresh });
});
afterEach(() => vi.useRealTimers());

describe('useBatchWatcher', () => {
  it('fetches on mount and again on each poll tick, until unmounted', async () => {
    let root!: ReturnType<typeof create>;
    act(() => {
      root = create(createElement(Probe));
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => void (await vi.advanceTimersByTimeAsync(BATCH_POLL_MS)));
    expect(refresh).toHaveBeenCalledTimes(2);
    act(() => root.unmount());
    await vi.advanceTimersByTimeAsync(BATCH_POLL_MS * 2);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('a failed poll is left for the next tick', async () => {
    refresh.mockRejectedValueOnce(new Error('down'));
    let root!: ReturnType<typeof create>;
    await act(async () => {
      root = create(createElement(Probe));
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });
});
