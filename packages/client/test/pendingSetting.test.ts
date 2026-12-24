import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  changeFrames,
  changeNow,
  outbox,
  usePendingSetting,
  usePresenceStore,
} from '../src/index.js';
import type { EffortLevel } from '@patch/wire';
import { memory } from './memory.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Effort = EffortLevel | null;
let real: Effort = null;
let failed: Effort[] = [];

function mount(chatId = 'c1') {
  let value!: ReturnType<typeof usePendingSetting<Effort>>;
  const Probe = (): null => {
    value = usePendingSetting<Effort>({
      chatId,
      name: 'chat.effort',
      valueOf: (b: { effort: Effort }) => b.effort,
      settled: (v) => real === v,
      timeoutMs: 8000,
      onFail: (v) => failed.push(v),
    });
    return null;
  };
  let root!: ReturnType<typeof create>;
  act(() => {
    root = create(createElement(Probe));
  });
  return {
    read: () => ({ pending: value.pending, shown: value.shown(real) }),
    rerender: () => act(() => root.update(createElement(Probe))),
    unmount: () => act(() => root.unmount()),
  };
}
const pick = (effort: Effort, chatId = 'c1'): Promise<void> =>
  act(async () => {
    changeNow('chat.effort', { chatId, effort });
    await vi.advanceTimersByTimeAsync(0);
  });
const result = (outcome: 'done' | 'refused', id?: string): Promise<void> =>
  act(async () => {
    const sentId = id ?? outbox.inLane('c1')[0]!.localId;
    changeFrames.result(
      outcome === 'done'
        ? { type: 'change.result', id: sentId, outcome }
        : { type: 'change.result', id: sentId, outcome, message: 'no' },
    );
    await vi.advanceTimersByTimeAsync(0);
  });

beforeEach(() => {
  vi.useFakeTimers();
  memory.clear();
  real = null;
  failed = [];
  changeFrames.takesChanges(true);
  usePresenceStore.setState({ connection: 'connecting' });
  for (const e of outbox.list()) outbox.discard(e.kind === 'turn' ? e.chatId : e.lane, e.localId);
});
afterEach(() => {
  for (const e of outbox.list()) outbox.discard(e.kind === 'turn' ? e.chatId : e.lane, e.localId);
  changeFrames.takesChanges(false);
  changeFrames.dropped();
  usePresenceStore.setState({ connection: 'connected' });
  vi.useRealTimers();
});

describe('a setting picked while the link is down', () => {
  it('reads as picked and pending past the confirm timeout, with no error', async () => {
    const view = mount();
    await pick('high');
    expect(view.read()).toEqual({ pending: true, shown: 'high' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(view.read()).toEqual({ pending: true, shown: 'high' });
    expect(failed).toEqual([]);
    view.unmount();
  });

  it('is still shown after leaving the chat and coming back', async () => {
    const first = mount();
    await pick('high');
    first.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    const second = mount();
    expect(second.read()).toEqual({ pending: true, shown: 'high' });
    second.unmount();
  });

  it('is confirmed when the link returns, the server takes it and the host agrees', async () => {
    const view = mount();
    await pick('high');
    act(() => usePresenceStore.setState({ connection: 'connected' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await result('done');
    // The server has it: only the gap to the host's own state is timed.
    expect(view.read()).toEqual({ pending: true, shown: 'high' });
    real = 'high';
    view.rerender();
    expect(view.read()).toEqual({ pending: false, shown: 'high' });
    expect(failed).toEqual([]);
    view.unmount();
  });

  it('says so when the server has it and the host never answers', async () => {
    const view = mount();
    await pick('high');
    act(() => usePresenceStore.setState({ connection: 'connected' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await result('done');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
    });
    expect(failed).toEqual(['high']);
    expect(view.read()).toEqual({ pending: false, shown: null });
    view.unmount();
  });

  it('reads the chat’s real value when refused; the entry stays as not sent', async () => {
    const view = mount();
    await pick('high');
    act(() => usePresenceStore.setState({ connection: 'connected' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await result('refused');
    expect(view.read()).toEqual({ pending: false, shown: null });
    expect(failed).toEqual([]);
    view.unmount();
  });

  it('a discarded pick reads the real value and starts no timer', async () => {
    const view = mount();
    await pick('high');
    act(() => outbox.discard('c1', outbox.inLane('c1')[0]!.localId));
    expect(view.read()).toEqual({ pending: false, shown: null });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(failed).toEqual([]);
    view.unmount();
  });

  it('a later pick replaces the earlier; another chat’s and another setting’s are not this one’s', async () => {
    const view = mount();
    await pick('high');
    await pick('low');
    expect(view.read()).toEqual({ pending: true, shown: 'low' });
    await pick('max', 'c2');
    act(() => changeNow('chat.model', { chatId: 'c1', model: 'm' }));
    expect(view.read()).toEqual({ pending: true, shown: 'low' });
    view.unmount();
  });

  it('a pick behind a change that is not sent reads the chat’s own value', async () => {
    const view = mount();
    act(() => changeNow('chat.model', { chatId: 'c1', model: 'm' }));
    act(() => usePresenceStore.setState({ connection: 'connected' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await pick('low');
    await result('refused');
    expect(view.read()).toEqual({ pending: false, shown: null });
    view.unmount();
  });

  it('a pick the host already reads is not pending', async () => {
    real = 'high';
    const view = mount();
    await pick('high');
    expect(view.read()).toEqual({ pending: false, shown: 'high' });
    view.unmount();
  });

  it('observed and clear are the confirm’s own', async () => {
    let seen!: ReturnType<typeof usePendingSetting<Effort>>;
    const Probe = (): null => {
      seen = usePendingSetting<Effort>({
        chatId: 'c1',
        name: 'chat.effort',
        valueOf: (b: { effort: Effort }) => b.effort,
        settled: () => false,
        timeoutMs: 8000,
      });
      return null;
    };
    act(() => void create(createElement(Probe)));
    act(() => seen.observed());
    act(() => seen.clear());
    expect(seen.pending).toBe(false);
  });
});
