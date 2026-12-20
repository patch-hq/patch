import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { linkWait } from '@patch/wire';
import { useLinkWait, usePendingConfirm } from '../src/index.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount<T>(hook: () => T): { current: () => T; unmount: () => void } {
  let value!: T;
  const Probe = (): null => {
    value = hook();
    return null;
  };
  let root!: ReturnType<typeof create>;
  act(() => {
    root = create(createElement(Probe));
  });
  return { current: () => value, unmount: () => act(() => root.unmount()) };
}

describe('useLinkWait', () => {
  it('follows the link wait as it changes', () => {
    const view = mount(useLinkWait);
    expect(view.current()).toBe(false);
    act(() => linkWait.set(true));
    expect(view.current()).toBe(true);
    act(() => linkWait.set(false));
    expect(view.current()).toBe(false);
    view.unmount();
  });
});

describe('usePendingConfirm', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const make = (hostValue: { v: number }, onFail?: (v: number) => void) =>
    mount(() =>
      usePendingConfirm<number>({ settled: (v) => v === hostValue.v, timeoutMs: 1000, onFail }),
    );

  it('shows the requested value until the host agrees', () => {
    const host = { v: 1 };
    const view = make(host);
    expect(view.current().shown(host.v)).toBe(1);
    act(() => view.current().request(2));
    expect(view.current().pending).toBe(true);
    expect(view.current().shown(host.v)).toBe(2);
    host.v = 2;
    act(() => view.current().request(2));
    expect(view.current().pending).toBe(false);
    view.unmount();
  });

  it('reports a failure once when the host stays silent, and shows the host value again', () => {
    const onFail = vi.fn();
    const host = { v: 1 };
    const view = make(host, onFail);
    act(() => view.current().request(2));
    act(() => void vi.advanceTimersByTime(1000));
    expect(onFail).toHaveBeenCalledTimes(1);
    expect(onFail).toHaveBeenCalledWith(2);
    expect(view.current().shown(host.v)).toBe(1);
    view.unmount();
  });

  it('settles on an observed event and clears on demand', () => {
    const view = make({ v: 1 });
    act(() => view.current().request(2));
    act(() => view.current().observed());
    expect(view.current().pending).toBe(false);
    act(() => view.current().request(3));
    act(() => view.current().clear());
    expect(view.current().pending).toBe(false);
    act(() => void vi.advanceTimersByTime(5000));
    view.unmount();
  });

  it('fails quietly without an onFail handler', () => {
    const view = make({ v: 1 });
    act(() => view.current().request(2));
    act(() => void vi.advanceTimersByTime(1000));
    expect(view.current().pending).toBe(false);
    view.unmount();
  });
});
