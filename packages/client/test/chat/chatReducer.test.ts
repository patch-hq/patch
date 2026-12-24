import { describe, expect, it } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { type DraftState, emptyLedger } from '../../src/chat/draft.js';
import { reduceEvents } from '../../src/chat/reduce.js';
import { newRow } from '../../src/chat/rows.js';

const base = (over: Partial<DraftState> = {}): DraftState => ({
  hydrated: true,
  chats: { c1: newRow('c1', 'h1', 'f') },
  timelines: {},
  branchGraphs: {},
  sideThreadPermissions: {},
  toolRunSummaries: {},
  running: {},
  providerContext: {},
  queueRefusal: null,
  ledger: emptyLedger(),
  ...over,
});

const all = () => true;

const note = (seq: number): WireEvent =>
  ({ type: 'chat.note', chatId: 'c1', seq, label: 'l', text: 't' }) as WireEvent;

describe('reduceEvents', () => {
  it('does not touch the input state', () => {
    const state = base();
    const d = reduceEvents(state, [note(3)], all)!;
    expect(d.timelines.c1).toEqual([
      expect.objectContaining({
        kind: 'line',
        line: expect.objectContaining({ type: 'note' }),
        seq: 3,
      }),
    ]);
    expect(state.timelines).toEqual({});
  });

  it('draws a re-delivered event once and still advances the cursor', () => {
    const d = reduceEvents(base(), [note(3), note(3), note(5)], all)!;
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
    expect(reduceEvents(base(), [unknown], all)).toBeNull();
    expect(reduceEvents(base(), [{ type: 'host.hello' } as unknown as WireEvent], all)).toBeNull();
  });

  it('ignores retracted chats and pending-spawn errors', () => {
    const ledger = { ...emptyLedger(), retracted: new Set(['c1']) };
    expect(reduceEvents(base({ ledger }), [note(1)], all)).toBeNull();
    const err = {
      type: 'chat.error',
      chatId: 'pending-spawn',
      seq: 0,
      error: { code: 'x', message: 'm' },
    };
    expect(reduceEvents(base(), [err as WireEvent], all)).toBeNull();
  });

  it('copies a ledger set once per batch and keeps it bounded', () => {
    const spawn = (id: string): WireEvent =>
      ({ type: 'chat.spawned', chatId: id, hostId: 'h', folder: 'f' }) as WireEvent;
    const state = base();
    const ids = Array.from({ length: 205 }, (_, i) => `n${i}`);
    const d = reduceEvents(state, ids.map(spawn), all)!;
    expect(d.ledger.rostered.size).toBe(200);
    expect(d.ledger.rostered.has('n0')).toBe(false);
    expect(state.ledger.rostered.size).toBe(0);
  });

  describe('a permission request', () => {
    const ask = (branchId?: string): WireEvent =>
      ({
        type: 'chat.permission_request',
        chatId: 'c1',
        seq: 4,
        requestId: 'r1',
        request: { tool: 'AskUserQuestion', args: {} },
        ...(branchId !== undefined ? { branchId } : {}),
      }) as WireEvent;

    it("on the active track, which names no branch, is the chat's own before its branches are known", () => {
      const d = reduceEvents(base(), [ask()], all)!;
      expect(d.chats.c1!.pendingPermissions.map((p) => p.requestId)).toEqual(['r1']);
    });

    it("on another branch goes to that branch's side panel", () => {
      const d = reduceEvents(base(), [ask('c1-b1')], all)!;
      expect(d.chats.c1!.pendingPermissions).toEqual([]);
      expect(d.sideThreadPermissions['c1::c1-b1']!.map((p) => p.requestId)).toEqual(['r1']);
    });
  });
});
