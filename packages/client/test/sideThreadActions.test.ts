import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOLD_MS, laneOf } from '@patch/outbox';
import {
  startSideThread,
  sendToBranch,
  stopBranch,
  sendBackToChat,
  ownThreadEvents,
} from '../src/lib/sideThreadActions.js';
import {
  changeFrames,
  outbox,
  useBranchSends,
  useDraftSend,
  usePresenceStore,
  useSendBackPending,
  type BranchSend,
} from '../src/index.js';
import { memory, platformBase, toasts, wire } from './memory.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const calls: string[] = [];
const store = {
  expectNewTab: (id: string) => void calls.push(`expect ${id}`),
  cancelNewTab: (id: string) => void calls.push(`cancel ${id}`),
};
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
/** The changes sent, as the frames inside them. */
const sent = () =>
  wire.sent.map((e) => (e.type === 'change' ? { id: e.id, ...e.event } : e)) as Array<
    { id: string; type: string } & Record<string, unknown>
  >;
const answer = (id: string, outcome: 'done' | 'later' = 'done'): void =>
  changeFrames.result({ type: 'change.result', id, outcome });

beforeEach(() => {
  usePresenceStore.setState(usePresenceStore.getInitialState(), true);
  usePresenceStore.setState({ connection: 'connected', hostOnline: true });
  memory.clear();
  wire.reset();
  toasts.reset();
  calls.length = 0;
  changeFrames.takesChanges(true);
});
afterEach(() => {
  vi.restoreAllMocks();
  changeFrames.dropped();
  for (const e of outbox.list()) outbox.discard(laneOf(e), e.localId);
});

describe('startSideThread', () => {
  it('expects the new tab and sends the request under its own id', async () => {
    startSideThread(store, 'c1', 3, 'why?', 'b1');
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    expect(calls).toEqual(['expect c1']);
    const [frame] = sent();
    expect(frame).toMatchObject({ type: 'chat.side_request', seq: 3, branchId: 'b1' });
    expect(frame!['localId']).toBe(frame!.id);
  });

  it('with no link it is kept, still expecting its tab, and goes when the link is back', async () => {
    wire.down = true;
    startSideThread(store, 'c1', 3, 'why?');
    await settle();
    expect(outbox.list()).toHaveLength(1);
    expect(calls).toEqual(['expect c1']);
    expect(toasts.errors).toHaveLength(0);
    wire.down = false;
    outbox.reconnected();
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    answer(sent()[0]!.id);
    await vi.waitFor(() => expect(outbox.list()).toHaveLength(0));
    expect(calls).toEqual(['expect c1']);
  });

  it('stops expecting a tab once it is discarded, or when the device cannot keep it', async () => {
    wire.down = true;
    startSideThread(store, 'c1', 3, 'why?');
    await settle();
    const [e] = outbox.list();
    outbox.discard(laneOf(e!), e!.localId);
    expect(calls).toEqual(['expect c1', 'cancel c1']);

    calls.length = 0;
    vi.spyOn(platformBase.storage, 'set').mockImplementation(() => {
      throw new Error('full');
    });
    startSideThread(store, 'c1', 3, 'why?');
    await vi.waitFor(() => expect(calls).toEqual(['expect c1', 'cancel c1']));
    expect(toasts.errors).toHaveLength(1);
  });
});

describe('what is sent to a side thread', () => {
  it('goes in order, its Stop beside it', async () => {
    void sendToBranch('c1', 'b1', 'hi');
    sendBackToChat('c1', 'b1');
    stopBranch('c1', 'b1');
    await vi.waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent().map((e) => e.type)).toEqual(['chat.input', 'chat.stop_request']);
    answer(sent()[0]!.id);
    await vi.waitFor(() => expect(sent()).toHaveLength(3));
    expect(sent()[2]).toMatchObject({ type: 'chat.send_back_request', branchId: 'b1' });
  });

  it('a socket lost before the answer sends the same message again under the same id', async () => {
    await sendToBranch('c1', 'b1', 'hi');
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    changeFrames.dropped();
    await settle();
    outbox.reconnected();
    await vi.waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1]).toEqual(sent()[0]);
  });

  it('one thread waiting never holds another', async () => {
    await sendToBranch('c1', 'b1', 'one');
    await sendToBranch('c1', 'b2', 'two');
    await vi.waitFor(() => expect(sent()).toHaveLength(2));
  });

  it('says so, and hands the text back, when the device cannot keep it', async () => {
    vi.spyOn(platformBase.storage, 'set').mockImplementation(() => {
      throw new Error('full');
    });
    expect(await sendToBranch('c1', 'b1', 'hi')).toBe(false);
    expect(toasts.errors).toHaveLength(1);
  });
});

describe('what a side thread shows of it', () => {
  let root: ReactTestRenderer | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
  });
  function show<T>(read: () => T): { now: T; again(): void } {
    const seen = {} as { now: T; again(): void };
    const Probe = (): null => {
      seen.now = read();
      return null;
    };
    act(() => {
      root = create(createElement(Probe));
    });
    seen.again = () => act(() => root!.update(createElement(Probe)));
    return seen;
  }

  it('keeps a message until the thread’s own transcript has it', async () => {
    let events: { localId?: string }[] = [];
    const seen = show<BranchSend[]>(() => useBranchSends('c1', 'b1', events));
    await act(async () => {
      await sendToBranch('c1', 'b1', 'hi');
      await settle();
    });
    expect(seen.now.map((s) => s.message)).toEqual(['hi']);
    const { localId } = seen.now[0]!;
    await act(async () => {
      answer(localId);
      await settle();
    });
    expect(outbox.list()).toHaveLength(0);
    expect(seen.now).toHaveLength(1);
    events = [{ localId }];
    seen.again();
    expect(seen.now).toHaveLength(0);
  });

  it('drops a message that is discarded', async () => {
    wire.down = true;
    const seen = show<BranchSend[]>(() => useBranchSends('c1', 'b1', []));
    await act(async () => {
      await sendToBranch('c1', 'b1', 'hi');
      await settle();
    });
    act(() => outbox.discard(seen.now[0]!.lane, seen.now[0]!.localId));
    expect(seen.now).toHaveLength(0);
  });

  it('says what a new thread and a send back wait for, and when they were not sent', async () => {
    usePresenceStore.setState({ connection: 'reconnecting', hasInternet: false } as never);
    const draft = { seq: 3, quotedMessage: 'q' };
    const seen = show(() => ({
      asked: useDraftSend('c1', draft, true),
      back: useSendBackPending('c1', 'b1'),
    }));
    expect(seen.now).toEqual({ asked: null, back: null });
    await act(async () => {
      startSideThread(store, 'c1', 3, 'why?');
      sendBackToChat('c1', 'b1');
      await settle();
    });
    const waiting = { phase: 'waiting', line: 'Sends when you’re back online' };
    expect(seen.now.asked).toMatchObject({ message: 'why?', state: waiting });
    expect(seen.now.back).toMatchObject({ state: waiting });

    const later = Date.now() + HOLD_MS + 1;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    seen.again();
    expect(seen.now.asked!.state).toMatchObject({
      phase: 'notSent',
      line: 'Not sent within an hour',
    });
    expect(seen.now.back!.state.phase).toBe('notSent');
  });
});

describe('ownThreadEvents', () => {
  const events = [{ seq: 1 }, { seq: 2 }, { seq: 3 }];
  it('keeps everything without a fork point', () => {
    expect(ownThreadEvents(events, null)).toEqual(events);
  });
  it('keeps what follows the fork point', () => {
    expect(ownThreadEvents(events, 2)).toEqual([{ seq: 3 }]);
  });
});
