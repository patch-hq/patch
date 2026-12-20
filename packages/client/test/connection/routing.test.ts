import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  configureClient,
  configureConnection,
  connectionPlatform,
  createSignal,
  FOLLOW_SYNC_MS,
  STORE_BATCH_MS,
} from '../../src/index.js';
import { chats } from '../memory.js';
import { harness } from './support.js';

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('routing a frame to its owner', () => {
  it('hands a frame to its handler', () => {
    const h = harness();
    const handle = vi.fn();
    h.conn.own('memories.changed', handle);
    h.greeted().receive({ type: 'memories.changed' });
    expect(handle).toHaveBeenCalledTimes(1);
  });

  it('says nothing about a type its surface ignores on purpose', () => {
    const h = harness();
    h.conn.ignore({ 'memories.changed': 'this surface has no memories page' });
    h.greeted().receive({ type: 'memories.changed' });
    expect(console.error).not.toHaveBeenCalled();
  });

  it('lists the types nobody owns, apart from the ones the connection consumes itself', () => {
    const h = harness();
    h.conn.own('memories.changed', () => undefined);
    expect(
      h.conn.unclaimed(['memories.changed', 'auth.ok', 'chat.history', 'folders.list']),
    ).toEqual(['folders.list']);
  });

  it('survives a frame that is not text', () => {
    const h = harness();
    const socket = h.greeted();
    expect(() => socket.onmessage?.({ data: new ArrayBuffer(1) })).not.toThrow();
  });

  it('reports a store that throws while committing, and keeps the connection', () => {
    const h = harness();
    h.conn.ownStream(['memories.changed'], {
      apply: () => {
        throw new Error('bad store');
      },
    });
    h.greeted().receive({ type: 'memories.changed' });
    vi.advanceTimersByTime(STORE_BATCH_MS);
    expect(h.platform.clientUpdate.storeFailed).toHaveBeenCalledWith(
      'store apply failed: bad store',
    );
    expect(h.conn.isOpen).toBe(true);
  });

  it('leaves a history page unowned on a surface that does not read history', () => {
    const h = harness({ readsHistory: false });
    h.greeted().receive({
      type: 'chat.history',
      requestId: 'r',
      chatId: 'c',
      entries: [],
      more: false,
      through: -1,
      pending: [],
      queued: [],
    });
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('no owner for chat.history'),
    );
  });

  it('commits what is still inside the batch window on request', () => {
    const h = harness();
    const apply = vi.fn();
    h.conn.ownStream(['memories.changed'], { apply });
    h.greeted().receive({ type: 'memories.changed' });
    h.conn.flush();
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('does not sync a pending follow change once closed', () => {
    const h = harness();
    h.conn.follow(() => ['a']);
    h.greeted();
    h.conn.followChanged();
    h.conn.close();
    vi.advanceTimersByTime(FOLLOW_SYNC_MS);
    expect(h.socket().frames.filter((f) => f.type === 'feed.follow')).toHaveLength(0);
  });
});

describe('listening to another owner', () => {
  it('stops when the connection does, so a rebuilt connection leaves no listener behind', () => {
    const h = harness();
    const signal = createSignal<number>();
    const heard = vi.fn();
    h.conn.listen(signal, heard);
    signal.emit(1);
    h.conn.close();
    signal.emit(2);
    expect(heard.mock.calls).toEqual([[1]]);
  });
});

describe('a surface without a connection platform', () => {
  it('fails loudly when it dials', () => {
    harness();
    configureClient({
      storage: { getString: () => undefined, set: () => undefined, remove: () => undefined },
      serverUrl: (p) => p,
      chats,
    });
    expect(() => connectionPlatform()).toThrow(/supplied no connection platform/);
  });

  it('is given one by its composition root', () => {
    const h = harness();
    configureClient({
      storage: { getString: () => undefined, set: () => undefined, remove: () => undefined },
      serverUrl: (p) => p,
      chats,
    });
    configureConnection(h.platform);
    expect(connectionPlatform()).toBe(h.platform);
  });
});
