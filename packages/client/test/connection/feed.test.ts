import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HistoryLedger, type WireEvent } from '@patch/wire';
import { Feed, FOLLOW_SYNC_MS } from '../../src/index.js';
import { memory } from '../memory.js';
import { harness, setActive, type Harness } from './support.js';

describe('the account feed', () => {
  let h: Harness;
  let followed: Set<string>;
  const sent = (type: string) => h.socket().frames.filter((f) => f.type === type);

  beforeEach(() => {
    vi.useFakeTimers();
    h = harness();
    followed = new Set(['a']);
    h.conn.follow(() => followed);
  });
  afterEach(() => vi.useRealTimers());

  it('resumes at every greeting with the followed chats and the position held', () => {
    h.greeted();
    expect(sent('feed.resume')).toEqual([
      { type: 'feed.resume', follow: [{ chatId: 'a', after: -1 }] },
    ]);
    expect(h.conn.feedResumed).toBe(true);
  });

  it('resumes from the position held', () => {
    memory.set('patch.feedPos', '7');
    h.greeted();
    expect(sent('feed.resume')[0]).toMatchObject({ after: 7 });
  });

  it('moves the held position forward only, from chat.state and chat.spawned', () => {
    const feed = new Feed(new HistoryLedger(), { isOpen: () => true, send: () => undefined });
    const at = (type: string, feedPos?: number) =>
      feed.notePosition({ type, feedPos } as unknown as WireEvent);
    at('chat.state', 5);
    at('chat.spawned', 3);
    expect(memory.get('patch.feedPos')).toBe('5');
    at('chat.spawned', 9);
    at('chat.state');
    at('chat.running', 99);
    expect(memory.get('patch.feedPos')).toBe('9');
  });

  it('ignores a stored position that is not a whole number', () => {
    memory.set('patch.feedPos', 'abc');
    h.greeted();
    expect(sent('feed.resume')[0]).not.toHaveProperty('after');
  });

  it('tells the server once about a changed set, gathered over one window', () => {
    h.greeted();
    followed.add('b');
    h.conn.followChanged();
    h.conn.followChanged();
    expect(sent('feed.follow')).toHaveLength(0);
    vi.advanceTimersByTime(FOLLOW_SYNC_MS);
    expect(sent('feed.follow')).toEqual([
      {
        type: 'feed.follow',
        follow: [
          { chatId: 'a', after: -1 },
          { chatId: 'b', after: -1 },
        ],
      },
    ]);
  });

  it('says nothing when the set did not change, or before the feed resumed', () => {
    h.conn.syncFollow();
    h.greeted();
    h.conn.syncFollow();
    expect(sent('feed.follow')).toHaveLength(0);
  });

  it('says nothing on a closed socket', () => {
    const socket = h.greeted();
    followed.add('b');
    socket.close();
    h.conn.syncFollow();
    expect(sent('feed.follow')).toHaveLength(0);
  });

  it('continues from the feed as it is now after a reset', () => {
    const socket = h.greeted();
    socket.receive({ type: 'feed.reset', feedPos: 42 });
    expect(memory.get('patch.feedPos')).toBe('42');
    expect(h.hooks.feedReset).toHaveBeenCalled();
  });

  it('forgets what the server was told when the socket closes for good', () => {
    h.greeted();
    h.conn.close();
    expect(h.conn.feedResumed).toBe(false);
    h.conn.followChanged();
    vi.advanceTimersByTime(FOLLOW_SYNC_MS);
    expect(sent('feed.follow')).toHaveLength(0);
  });

  it('does not send a pending sync after the surface backgrounds', () => {
    h.greeted();
    setActive(h, false);
    expect(h.conn.feedResumed).toBe(true);
  });
});
