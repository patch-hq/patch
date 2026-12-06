import { describe, expect, it } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { emptyLedger, type DraftState } from '../stores/chat/draft.js';
import { reduceEvents } from '../stores/chat/reduce.js';
import { emptyRow } from '../stores/chat/rows.js';

const base = (over: Partial<DraftState> = {}): DraftState => ({
  hydrated: true,
  chats: { c1: emptyRow('c1', 'f') },
  timelines: {},
  turnEnds: {},
  branchGraphs: {},
  sideThreadPermissions: {},
  toolRunSummaries: {},
  voiceHandoffs: {},
  delegateUpdates: {},
  queueRefusal: null,
  ledger: emptyLedger(),
  ...over,
});

const note = (seq: number): WireEvent =>
  ({ type: 'chat.note', chatId: 'c1', seq, label: 'l', text: 't' }) as WireEvent;

describe('reduceEvents', () => {
  it('stamps entries with the given clock and does not touch the input state', () => {
    const state = base();
    const d = reduceEvents(state, [note(3)], 1234)!;
    expect(d.timelines.c1).toEqual([expect.objectContaining({ kind: 'note', seq: 3, at: 1234 })]);
    expect(state.timelines).toEqual({});
  });

  it('draws a re-delivered event once and still advances the cursor', () => {
    const d = reduceEvents(base(), [note(3), note(3), note(5)])!;
    expect(d.timelines.c1!.map((e) => e.seq)).toEqual([3, 5]);
    expect(d.chats.c1!.lastSeq).toBe(5);
  });

  it('returns null when nothing was handled or admitted', () => {
    const unknown = {
      type: 'chat.note',
      chatId: 'ghost',
      seq: 1,
      label: 'l',
      text: 't',
    } as WireEvent;
    expect(reduceEvents(base(), [unknown])).toBeNull();
    expect(reduceEvents(base(), [{ type: 'host.hello' } as unknown as WireEvent])).toBeNull();
  });

  it('ignores retracted chats and pending-spawn errors', () => {
    const ledger = { ...emptyLedger(), retracted: new Set(['c1']) };
    expect(reduceEvents(base({ ledger }), [note(1)])).toBeNull();
    const err = {
      type: 'chat.error',
      chatId: 'pending-spawn',
      seq: 0,
      error: { code: 'x', message: 'm' },
    };
    expect(reduceEvents(base(), [err as WireEvent])).toBeNull();
  });

  it('copies a ledger set once per batch and keeps it bounded', () => {
    const spawn = (id: string): WireEvent =>
      ({ type: 'chat.spawned', chatId: id, hostId: 'h', folder: 'f' }) as WireEvent;
    const state = base();
    const ids = Array.from({ length: 205 }, (_, i) => `n${i}`);
    const d = reduceEvents(state, ids.map(spawn))!;
    expect(d.ledger.rostered.size).toBe(200);
    expect(d.ledger.rostered.has('n0')).toBe(false);
    expect(state.ledger.rostered.size).toBe(0);
  });
});
