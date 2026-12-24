import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  useQuestionCountdown,
  type QuestionCountdownView,
  type QuestionExpiry,
} from '../src/index.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderHook(expiry: QuestionExpiry): { result: { current: QuestionCountdownView } } {
  const result = { current: undefined as unknown as QuestionCountdownView };
  const Probe = (): null => {
    result.current = useQuestionCountdown(expiry);
    return null;
  };
  act(() => {
    create(createElement(Probe));
  });
  return { result };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
});
afterEach(() => vi.useRealTimers());

const window60 = { windowMs: 60_000 };

describe('useQuestionCountdown', () => {
  it('counts down to the host deadline, not from mount', () => {
    const { result } = renderHook({ at: 1_045_000, ...window60 });
    expect(result.current.secondsLeft).toBe(45);
    expect(result.current.fraction).toBeCloseTo(0.75);
    expect(result.current.label).toBe('45 seconds left to answer');
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(result.current.secondsLeft).toBe(15);
  });

  it('rounds the last second up and stops at expired', () => {
    const { result } = renderHook({ at: 1_000_400, ...window60 });
    expect(result.current.secondsLeft).toBe(1);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(result.current).toMatchObject({ expired: true, secondsLeft: 0, fraction: 0 });
    expect(result.current.label).toBe('question expired');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('expires even when it is redrawn after the deadline but before its next tick', () => {
    const expiry = { at: 1_000_400, ...window60 };
    const result = { current: undefined as unknown as QuestionCountdownView };
    const Probe = ({ n }: { n: number }): null => {
      void n;
      result.current = useQuestionCountdown(expiry);
      return null;
    };
    let root!: ReturnType<typeof create>;
    act(() => {
      root = create(createElement(Probe, { n: 0 }));
    });
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(result.current.secondsLeft).toBe(1);
    // A busy page redraws late: the deadline has passed, the next tick has not run.
    vi.setSystemTime(1_000_450);
    act(() => root.update(createElement(Probe, { n: 1 })));
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(result.current).toMatchObject({ expired: true, secondsLeft: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('holds a full window while paused', () => {
    const { result } = renderHook({ at: 1_010_000, paused: true, ...window60 });
    expect(result.current).toMatchObject({ paused: true, expired: false, fraction: 1 });
    expect(result.current.label).toContain('paused');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('has no fraction for a window of zero', () => {
    const { result } = renderHook({ at: 1_000_000, windowMs: 0 });
    expect(result.current.fraction).toBe(0);
  });
});
