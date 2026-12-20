// spec/15 § Chat detail — a turn a person ended is noted by `turnId` from the
// server's `chat.stopped` / `chatStatus.lastEnd` and drawn as its own line, after
// the entry it ended on. The surface works out nothing from the status it sees.

import { describe, it, expect, beforeEach } from 'vitest';
import { rowsStateOf } from '@patch/wire/rows';
import { useChatStore } from '@patch/client';

const tl = () => useChatStore.getState().timelines['c1'] ?? [];
const ends = () => rowsStateOf(tl()).turnEnds;

beforeEach(() => {
  useChatStore.getState()._reset();
  useChatStore.getState().show('c1');
  const s = useChatStore.getState();
  s.applyEvent({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '~/p' });
  s.applyEvent({ type: 'chat.message', chatId: 'c1', seq: 1, role: 'user', content: 'refactor' });
  s.applyEvent({ type: 'chat.message_delta', chatId: 'c1', messageSeq: 2, delta: 'Reading' });
});

describe('noteHistoryTurnEnds (a reloaded chat)', () => {
  it('draws every earlier stop at its own entry, once, and skips turns with no line', () => {
    const s = useChatStore.getState();
    s.noteHistoryTurnEnds('c1', [
      { turnId: 't1', cause: 'stopped', seq: 1 },
      { turnId: 't2', cause: 'interrupted', seq: 2 },
      { turnId: 't3', cause: 'completed', seq: 2 },
    ]);
    s.noteHistoryTurnEnds('c1', [{ turnId: 't1', cause: 'stopped', seq: 1 }]);
    expect(ends()).toEqual([{ turnId: 't1', cause: 'stopped', anchor: 'm1' }]);
  });
});

describe('a stop by something other than the user', () => {
  it('draws nothing, from a reloaded page or a live chat.stopped; a user stop keeps its stoppedBy', () => {
    const s = useChatStore.getState();
    s.noteHistoryTurnEnds('c1', [
      { turnId: 't1', cause: 'stopped', stoppedBy: 'other', seq: 1 },
      { turnId: 't2', cause: 'stopped', stoppedBy: 'user', seq: 2 },
    ]);
    s.applyEvent({
      type: 'chat.stopped',
      chatId: 'c1',
      reason: 'user-stop',
      turnId: 't3',
      cause: 'stopped',
      stoppedBy: 'other',
    });
    expect(ends()).toEqual([{ turnId: 't2', cause: 'stopped', stoppedBy: 'user', anchor: 'm2' }]);
  });
});

describe('chat.stopped', () => {
  it('notes the stop by its turn and settles the streaming reply', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.stopped',
      chatId: 'c1',
      reason: 'user-stop',
      turnId: 't1',
      cause: 'stopped',
    });
    expect(ends()).toEqual([{ turnId: 't1', cause: 'stopped', anchor: 'm2' }]);
    expect(tl().find((e) => e.role === 'assistant')?.streaming).toBe(false);
  });

  it('notes nothing from a host that states no turn or cause', () => {
    useChatStore.getState().applyEvent({ type: 'chat.stopped', chatId: 'c1', reason: 'user-stop' });
    expect(ends()).toEqual([]);
  });

  it('notes an end the status states once, however often it is re-sent', () => {
    const s = useChatStore.getState();
    const state = (lastUpdated: number) =>
      s.applyEvent({
        type: 'chat.state',
        chatId: 'c1',
        chatStatus: { state: 'idle', since: 0, lastEnd: { turnId: 't1', cause: 'stopped' } },
        permissionMode: 'default',
        lastUpdated,
      } as never);
    state(Date.now() + 1000);
    state(Date.now() + 2000);
    s.applyEvent({
      type: 'chat.stopped',
      chatId: 'c1',
      reason: 'user-stop',
      turnId: 't1',
      cause: 'stopped',
    });
    expect(ends()).toHaveLength(1);
    expect(ends()[0]?.cause).toBe('stopped');
  });

  it('draws no line for a completed or failed end', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.stopped',
      chatId: 'c1',
      reason: 'x',
      turnId: 't1',
      cause: 'failed',
    });
    expect(ends()).toEqual([]);
  });
});

describe('chat.stopped by something other than the Stop button', () => {
  it('is not noted: an interrupted turn has no line', () => {
    useChatStore.getState().applyEvent({
      type: 'chat.stopped',
      chatId: 'c1',
      reason: 'interrupted',
      turnId: 't1',
      cause: 'interrupted',
    });
    expect(ends()).toEqual([]);
  });
});
