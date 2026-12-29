import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAsks, plainDeadline, type AskPeers } from '../src/peer-asks.js';

type Frame = { type: string; requestId?: string };

function setup() {
  let onFrame: (frame: Frame, from: string | null) => boolean = () => false;
  let onGone: (peerId: string, uncertain?: boolean) => void = () => undefined;
  const sent: Frame[] = [];
  const peers: AskPeers<Frame> = {
    route: (_s, frame) => (sent.push(frame), 'p'),
    onFrame: (h) => void (onFrame = h),
    onGone: (h) => void (onGone = h),
  };
  let n = 0;
  const asks = createAsks<Frame, { q: 'a' }>(
    peers,
    { q: 'a' },
    { idGenerator: () => `r${++n}`, logger: { warn: vi.fn() }, deadline: plainDeadline },
  );
  const ask = (a: { timeoutMs: number | null; survivesUncertainDrop?: boolean }) =>
    asks.ask({
      surfaceId: 's',
      frame: (requestId: string) => ({ type: 'q' as const, requestId }),
      ...a,
    });
  return {
    asks,
    ask,
    sent,
    hear: (f: Frame) => onFrame(f, 'p'),
    gone: (u?: boolean) => onGone('p', u),
  };
}

describe('asks that outlive an uncertain drop', () => {
  afterEach(() => vi.useRealTimers());

  it('settles every ask offline when the drop is not marked uncertain', async () => {
    const t = setup();
    const p = t.ask({ timeoutMs: 1_000, survivesUncertainDrop: true });
    t.gone();
    expect(await p).toMatchObject({ kind: 'offline' });
    expect(t.asks.inFlight()).toBe(0);
  });

  it('settles offline on an uncertain drop unless the ask survives it', async () => {
    const t = setup();
    const p = t.ask({ timeoutMs: 1_000 });
    t.gone(true);
    expect(await p).toMatchObject({ kind: 'offline' });
  });

  it('keeps an ask that survives an uncertain drop, so the answer on the next link still counts', async () => {
    const t = setup();
    const p = t.ask({ timeoutMs: 1_000, survivesUncertainDrop: true });
    t.gone(true);
    expect(t.asks.inFlight()).toBe(1);
    t.hear({ type: 'a', requestId: 'r1' });
    expect(await p).toMatchObject({ kind: 'answer' });
  });

  it('still times out an ask that survived a drop', async () => {
    vi.useFakeTimers();
    const t = setup();
    const p = t.ask({ timeoutMs: 1_000, survivesUncertainDrop: true });
    t.gone(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await p).toMatchObject({ kind: 'timeout' });
  });
});

describe('an ask with no timeout', () => {
  it('waits for the answer however long it takes', async () => {
    vi.useFakeTimers();
    const t = setup();
    const p = t.ask({ timeoutMs: null });
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(t.asks.inFlight()).toBe(1);
    t.hear({ type: 'a', requestId: 'r1' });
    expect(await p).toMatchObject({ kind: 'answer' });
    vi.useRealTimers();
  });

  it('ends when the peer is lost', async () => {
    const t = setup();
    const p = t.ask({ timeoutMs: null });
    t.gone();
    expect(await p).toMatchObject({ kind: 'offline' });
  });
});
