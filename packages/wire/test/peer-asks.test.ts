import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAsks, plainDeadline, type AskPeers } from '../src/peer-asks.js';

type Frame = { type: string; requestId?: string };

function setup(
  o: {
    resolve?: () => string | null;
    send?: (frame: Frame, peerId: string, t: ReturnType<typeof setup>) => boolean;
    ids?: string[];
  } = {},
) {
  let onFrame: (frame: Frame, from: string | null) => boolean = () => false;
  let onGone: (peerId: string, uncertain?: boolean) => void = () => undefined;
  const sent: Frame[] = [];
  const peers: AskPeers<Frame> = {
    resolve: o.resolve ?? (() => 'p'),
    send: (_s, frame, peerId) => (sent.push(frame), o.send ? o.send(frame, peerId, t) : true),
    onFrame: (h) => void (onFrame = h),
    onGone: (h) => void (onGone = h),
  };
  let n = 0;
  const asks = createAsks<Frame, { q: 'a' }>(
    peers,
    { q: 'a' },
    {
      idGenerator: () => o.ids?.[n++] ?? `r${++n}`,
      logger: { warn: vi.fn() },
      deadline: plainDeadline,
    },
  );
  const ask = (a: { timeoutMs: number | null; survivesUncertainDrop?: boolean }) =>
    asks.ask({
      surfaceId: 's',
      frame: (requestId: string) => ({ type: 'q' as const, requestId }),
      ...a,
    });
  const t = {
    asks,
    ask,
    sent,
    hear: (f: Frame) => onFrame(f, 'p'),
    gone: (u?: boolean) => onGone('p', u),
  };
  return t;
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

describe('an ask knows its peer before the frame goes', () => {
  it('names the resolved peer when the frame does not go', async () => {
    const t = setup({ send: () => false });
    expect(await t.ask({ timeoutMs: 1_000 })).toEqual({ kind: 'offline', peerId: 'p' });
    expect(t.asks.inFlight()).toBe(0);
  });

  it('is offline with no peer when none can be resolved, and sends nothing', async () => {
    const t = setup({ resolve: () => null });
    expect(await t.ask({ timeoutMs: 1_000 })).toEqual({ kind: 'offline', peerId: null });
    expect(t.sent).toEqual([]);
  });

  it('matches an answer given inside the send', async () => {
    const t = setup({
      send: (frame, _p, t) => (t.hear({ type: 'a', requestId: frame.requestId }), true),
    });
    expect(await t.ask({ timeoutMs: 1_000 })).toMatchObject({ kind: 'answer', peerId: 'p' });
    expect(t.asks.inFlight()).toBe(0);
  });

  it('ends offline when the peer goes away inside the send', async () => {
    const t = setup({ send: (_f, _p, t) => (t.gone(), true) });
    expect(await t.ask({ timeoutMs: 1_000 })).toEqual({ kind: 'offline', peerId: 'p' });
    expect(t.asks.inFlight()).toBe(0);
  });
});

describe('an ask never hangs', () => {
  it('refuses an id that is already waiting and leaves the first ask alone', async () => {
    const t = setup({ ids: ['same', 'same'] });
    const first = t.ask({ timeoutMs: null });
    expect(() => t.ask({ timeoutMs: null })).toThrow(/already waiting/);
    expect(t.asks.inFlight()).toBe(1);
    t.hear({ type: 'a', requestId: 'same' });
    expect(await first).toMatchObject({ kind: 'answer' });
  });

  it('rejects an ask whose stream handler throws, without throwing into the link', async () => {
    const t = setup();
    const p = t.asks.ask({
      surfaceId: 's',
      timeoutMs: 1_000,
      frame: (requestId: string) => ({ type: 'q' as const, requestId }),
      stream: {
        types: ['chunk'],
        onFrame: () => {
          throw new Error('bad chunk');
        },
      },
    });
    expect(t.hear({ type: 'chunk', requestId: 'r1' })).toBe(true);
    await expect(p).rejects.toThrow('bad chunk');
    expect(t.asks.inFlight()).toBe(0);
  });
});
