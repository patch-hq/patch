// spec/15 § Chat detail — a turn a person ended is noted by `turnId` from the
// server's `chat.stopped` / `chatStatus.lastEnd` and drawn as its own line, after
// the entry it ended on. The surface works out nothing from the status it sees.

import { describe, it, expect, beforeEach } from 'vitest';
import { useChatStore } from '../src/stores/chatStore';
import { groupToolRuns, insertTurnEnds } from '../src/lib/toolSummary';

const tl = () => useChatStore.getState().timelines['c1'] ?? [];
const ends = () => useChatStore.getState().turnEnds['c1'] ?? [];

beforeEach(() => {
  useChatStore.getState()._reset();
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
    expect(ends()).toEqual([{ turnId: 't1', cause: 'stopped', anchor: { seq: 1 } }]);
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
    expect(ends()).toEqual([
      { turnId: 't2', cause: 'stopped', stoppedBy: 'user', anchor: { seq: 2 } },
    ]);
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
    expect(ends()).toEqual([{ turnId: 't1', cause: 'stopped', anchor: { seq: 2 } }]);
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

describe('insertTurnEnds', () => {
  const rows = () => groupToolRuns(tl());

  it('puts the line after the entry the turn ended on', () => {
    useChatStore
      .getState()
      .applyEvent({ type: 'chat.message', chatId: 'c1', seq: 3, role: 'user', content: 'next' });
    const placed = insertTurnEnds(rows(), [{ turnId: 't1', cause: 'stopped', anchor: { seq: 2 } }]);
    expect(
      placed.map((r) =>
        r.kind === 'turnEnd' ? r.text : r.kind === 'entry' ? r.entry.seq : r.kind,
      ),
    ).toEqual([1, 2, 'Stopped', 3]);
  });

  it('draws nothing for an interruption', () => {
    expect(insertTurnEnds(rows(), [{ turnId: 't2', cause: 'interrupted', anchor: null }])).toEqual(
      rows(),
    );
  });

  it('adds nothing for a cause with no line of its own', () => {
    expect(insertTurnEnds(rows(), [{ turnId: 't3', cause: 'cut-off', anchor: null }])).toEqual(
      rows(),
    );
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
