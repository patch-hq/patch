import { describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import {
  Batcher,
  EventRegistry,
  STORE_BATCH_MS,
  createSignal,
} from '../../src/connection/index.js';

const ev = (type: string): WireEvent => ({ type }) as unknown as WireEvent;

describe('createSignal', () => {
  it('tells every subscriber, and a subscriber can leave', () => {
    const signal = createSignal<number>();
    const a = vi.fn();
    const b = vi.fn();
    const leave = signal.subscribe(a);
    signal.subscribe(b);
    signal.emit(1);
    leave();
    signal.emit(2);
    expect(a.mock.calls).toEqual([[1]]);
    expect(b.mock.calls).toEqual([[1], [2]]);
  });

  it('lets a listener leave while it is being told', () => {
    const signal = createSignal<void>();
    const second = vi.fn();
    const leave = signal.subscribe(() => leave());
    signal.subscribe(second);
    signal.emit();
    signal.emit();
    expect(second).toHaveBeenCalledTimes(2);
  });
});

describe('EventRegistry', () => {
  it('gives each type one owner and refuses a second claim', () => {
    const registry = new EventRegistry();
    registry.own('chat.running', () => undefined);
    expect(() => registry.own('chat.running', () => undefined)).toThrow(/already has an owner/);
    expect(() => registry.ownStream(['chat.running'], { apply: () => undefined })).toThrow(
      /already has an owner/,
    );
    expect(() => registry.ignore({ 'chat.running': 'no' })).toThrow(/already has an owner/);
  });

  it('ignores exact keys and globs, each with a reason', () => {
    const registry = new EventRegistry();
    registry.ignore({ 'a.b': 'exact', 'x.*.y': 'glob (a.b)' });
    expect(registry.entryFor('a.b')).toEqual({ kind: 'ignored', reason: 'exact' });
    expect(registry.entryFor('x.mid.y')?.kind).toBe('ignored');
    expect(registry.entryFor('x+y')).toBeUndefined();
    expect(registry.unclaimed(['a.b', 'x.q.y', 'other'])).toEqual(['other']);
  });

  it('refuses an ignore entry without a reason', () => {
    expect(() => new EventRegistry().ignore({ 'a.b': '  ' })).toThrow(/needs a reason/);
  });
});

describe('Batcher', () => {
  const setup = () => {
    vi.useFakeTimers();
    const outcome = { committed: vi.fn(), failed: vi.fn() };
    return { batcher: new Batcher(outcome), outcome };
  };

  it('commits a burst once per sink, in arrival order, after one frame', () => {
    const { batcher, outcome } = setup();
    const applied: string[][] = [];
    const sink = {
      apply: (b: WireEvent[]) => applied.push(b.map((e) => e.type)),
      afterApply: vi.fn(),
    };
    batcher.push(ev('one'), sink);
    batcher.push(ev('two'), sink);
    expect(applied).toEqual([]);
    vi.advanceTimersByTime(STORE_BATCH_MS);
    expect(applied).toEqual([['one', 'two']]);
    expect(outcome.committed).toHaveBeenCalledTimes(1);
    expect(sink.afterApply).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('keeps out an event its sink declines on arrival', () => {
    const { batcher } = setup();
    const apply = vi.fn();
    batcher.push(ev('one'), { observe: () => false, apply });
    batcher.flush();
    expect(apply).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('reports a sink that throws and carries on with the others', () => {
    const { batcher, outcome } = setup();
    const after = vi.fn();
    const good = vi.fn();
    batcher.push(ev('one'), {
      apply: () => {
        throw new Error('boom');
      },
      afterApply: after,
    });
    batcher.push(ev('two'), { apply: good });
    batcher.flush();
    expect(outcome.failed).toHaveBeenCalledWith(expect.objectContaining({ message: 'boom' }));
    expect(after).not.toHaveBeenCalled();
    expect(good).toHaveBeenCalled();
    expect(outcome.committed).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});
