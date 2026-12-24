import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  deviceCopy,
  loadView,
  useLoad,
  useLoadView,
  SLOW_MS,
  type LoadView,
} from '../src/index.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('what a load shows', () => {
  const idle = { hasValue: false, pending: false, error: null, slow: false };

  it.each([
    [
      'a value, whatever else is true',
      { ...idle, hasValue: true, pending: true, error: 'x', slow: true },
      'shown',
    ],
    ['nothing yet, and nothing asked', idle, 'loading'],
    ['asked a moment ago', { ...idle, pending: true }, 'loading'],
    ['asked a while ago', { ...idle, pending: true, slow: true }, 'slow'],
    ['asked again after a refusal', { ...idle, pending: true, error: 'x' }, 'loading'],
    ['refused, and not asked again', { ...idle, error: 'x' }, 'failed'],
  ] as const)('%s', (_name, facts, view) => expect(loadView(facts)).toBe(view));
});

describe('how long a load has been asking', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });
  afterEach(() => vi.useRealTimers());

  type Facts = Parameters<typeof useLoadView>[0];
  function mount(facts: Facts): { view: () => LoadView; set(facts: Facts): void } {
    let current: LoadView = 'loading';
    let given = facts;
    const Probe = (): null => {
      current = useLoadView(given);
      return null;
    };
    let tree!: ReturnType<typeof create>;
    act(() => void (tree = create(createElement(Probe))));
    return {
      view: () => current,
      set(next) {
        given = next;
        act(() => tree.update(createElement(Probe)));
      },
    };
  }

  it('turns slow once the wait passes the limit, and goes back when it settles', () => {
    const m = mount({ hasValue: false, pending: true, error: null });
    act(() => void vi.advanceTimersByTime(SLOW_MS - 1000));
    expect(m.view()).toBe('loading');
    act(() => void vi.advanceTimersByTime(1000));
    expect(m.view()).toBe('slow');
    m.set({ hasValue: true, pending: false, error: null });
    expect(m.view()).toBe('shown');
  });

  it('counts from when the load began, not from when the screen opened', () => {
    const m = mount({
      hasValue: false,
      pending: true,
      error: null,
      since: Date.now() - SLOW_MS - 1,
    });
    expect(m.view()).toBe('slow');
  });

  it('starts again for the next ask', () => {
    const m = mount({ hasValue: false, pending: true, error: null });
    act(() => void vi.advanceTimersByTime(SLOW_MS));
    m.set({ hasValue: false, pending: false, error: 'x' });
    expect(m.view()).toBe('failed');
    m.set({ hasValue: false, pending: true, error: 'x' });
    expect(m.view()).toBe('loading');
  });
});

describe('a device copy as a screen reads it', () => {
  it('is loading while the first ask is out, then the value, and says when it needs Retry', async () => {
    let answer!: (v: string) => void;
    const copy = deviceCopy('screen', () => new Promise<string>((r) => (answer = r)));
    let seen!: ReturnType<typeof useLoad<string>>;
    const Probe = (): null => {
      seen = useLoad(copy);
      return null;
    };
    act(() => void create(createElement(Probe)));
    expect(seen.view).toBe('loading');
    act(() => void copy.refresh());
    expect(seen.view).toBe('loading');
    await act(async () => {
      answer('a');
      await Promise.resolve();
    });
    expect(seen).toMatchObject({ view: 'shown', value: 'a' });
    expect(seen.retry).toBe(copy.retry);
  });
});
