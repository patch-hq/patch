import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, useDelegateHistory, type DelegateHistoryEvent } from '../src/index.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ev = (seq: number): Record<string, unknown> => ({
  seq,
  role: 'assistant',
  content: `m${seq}`,
});
type Read = ReturnType<typeof useDelegateHistory>;
let now: Read;
let root: ReturnType<typeof create>;
const props = { parent: 'p', delegate: 'd', version: 'v1' };
const Probe = (): null => {
  now = useDelegateHistory(props.parent, props.delegate, props.version);
  return null;
};
const render = async (): Promise<void> => {
  await act(async () => {
    if (root) root.update(createElement(Probe));
    else root = create(createElement(Probe));
  });
};
const seqs = (): number[] => now.events.map((e: DelegateHistoryEvent) => e.seq);

beforeEach(() => {
  Object.assign(props, { parent: 'p', delegate: 'd', version: 'v1' });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined as never;
  vi.restoreAllMocks();
});

describe('useDelegateHistory', () => {
  it('reads from the start, then only the events after the last held', async () => {
    const get = vi
      .spyOn(api, 'getDelegateHistory')
      .mockResolvedValueOnce({ events: [ev(0), ev(1)] })
      .mockResolvedValueOnce({ events: [ev(2)] });
    await render();
    expect(seqs()).toEqual([0, 1]);
    expect(now.loading).toBe(false);
    props.version = 'v2';
    await render();
    expect(get).toHaveBeenLastCalledWith('p', 'd', 2);
    expect(seqs()).toEqual([0, 1, 2]);
  });

  it('a change of version while a read is in flight is not lost', async () => {
    let first!: (r: { events: Array<Record<string, unknown>> }) => void;
    const get = vi
      .spyOn(api, 'getDelegateHistory')
      .mockImplementationOnce(() => new Promise((ok) => (first = ok)))
      .mockResolvedValueOnce({ events: [ev(0), ev(1)] });
    await render();
    props.version = 'v2';
    await render();
    await act(async () => first({ events: [ev(0)] }));
    expect(get).toHaveBeenCalledTimes(2);
    expect(seqs()).toEqual([0, 1]);
  });

  it('says so when a read fails, and recovers on the next', async () => {
    vi.spyOn(api, 'getDelegateHistory')
      .mockRejectedValueOnce(new Error('x'))
      .mockResolvedValueOnce({ events: [ev(0)] });
    await render();
    expect(now.failed).toBe(true);
    props.version = 'v2';
    await render();
    expect(now.failed).toBe(false);
    expect(seqs()).toEqual([0]);
  });

  it('ignores a failure from a read that was abandoned', async () => {
    let fail!: (e: Error) => void;
    vi.spyOn(api, 'getDelegateHistory')
      .mockImplementationOnce(() => new Promise((_, no) => (fail = no)))
      .mockResolvedValueOnce({ events: [ev(0)] });
    await render();
    props.version = 'v2';
    await render();
    await act(async () => fail(new Error('late')));
    expect(now.failed).toBe(false);
  });

  it('starts over for another agent', async () => {
    vi.spyOn(api, 'getDelegateHistory')
      .mockResolvedValueOnce({ events: [ev(0)] })
      .mockResolvedValueOnce({ events: [ev(5)] });
    await render();
    props.delegate = 'other';
    await render();
    expect(seqs()).toEqual([5]);
  });
});
