// An open question tells the host the user is still working on it, at most once per gap.

import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useQuestionActivity } from '../src/index.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Props {
  active: boolean;
  signal: unknown[];
  ping: (() => void) | undefined;
  windowMs?: number;
}

function mount(first: Props) {
  const Probe = (p: Props): null => {
    useQuestionActivity(p.active, p.signal, p.ping, p.windowMs);
    return null;
  };
  let root!: ReturnType<typeof create>;
  act(() => {
    root = create(createElement(Probe, first));
  });
  return {
    update: (p: Props) => act(() => root.update(createElement(Probe, p))),
    unmount: () => act(() => root.unmount()),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('useQuestionActivity', () => {
  it('does not ping on mount, pings on the first change, then holds the next to the end of the gap', () => {
    const ping = vi.fn();
    const base = { active: true, ping };
    const view = mount({ ...base, signal: [0] });
    expect(ping).not.toHaveBeenCalled();
    view.update({ ...base, signal: [1] });
    expect(ping).toHaveBeenCalledTimes(1);
    view.update({ ...base, signal: [2] });
    view.update({ ...base, signal: [3] });
    expect(ping).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5_000);
    expect(ping).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it('shortens the gap to a third of a short expiry window', () => {
    const ping = vi.fn();
    const base = { active: true, ping, windowMs: 3_000 };
    const view = mount({ ...base, signal: [0] });
    view.update({ ...base, signal: [1] });
    view.update({ ...base, signal: [2] });
    vi.advanceTimersByTime(1_000);
    expect(ping).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it('stays quiet when inactive or with nobody to tell, and drops a queued ping on unmount or when it goes inactive', () => {
    const ping = vi.fn();
    const quiet = mount({ active: false, ping, signal: [0] });
    quiet.update({ active: false, ping, signal: [1] });
    quiet.unmount();
    const nobody = mount({ active: true, ping: undefined, signal: [0] });
    nobody.update({ active: true, ping: undefined, signal: [1] });
    nobody.unmount();
    expect(ping).not.toHaveBeenCalled();

    const view = mount({ active: true, ping, signal: [0] });
    view.update({ active: true, ping, signal: [1] });
    view.update({ active: true, ping, signal: [2] });
    view.update({ active: false, ping, signal: [2] });
    vi.advanceTimersByTime(5_000);
    expect(ping).toHaveBeenCalledTimes(1);
    view.unmount();
    const gone = mount({ active: true, ping, signal: [0] });
    gone.update({ active: true, ping, signal: [1] });
    gone.update({ active: true, ping, signal: [2] });
    gone.unmount();
    vi.advanceTimersByTime(5_000);
    expect(ping).toHaveBeenCalledTimes(2);
  });
});
