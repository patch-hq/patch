import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { create } from 'zustand';
import { SWITCH_NOTICE_MAX_MS } from '@patch/wire/call-bar';
import type { CallStore } from '@patch/wire/call-controller';
import type { CallRequest } from '@patch/wire/call-command';
import { heldBy, type CallRecord } from '@patch/wire/call-model';
import { createCallRecordSlice, createCallSurface, usePresenceStore } from '../src/index.js';
import { changeFrames } from '../src/changes/frames.js';
import { CALL_REACH_MS } from '../src/changes/kinds.js';
import { wire } from './memory.js';

const ME = 'me';

interface View extends CallStore {
  mine: string | null;
  switchedTo: object | null;
  waiting: boolean;
}

const store = () =>
  create<View>((set, get) => ({
    mine: null,
    switchedTo: null,
    waiting: true,
    ...createCallRecordSlice<View>(set, get, {
      view: (s, calls, surfaceId) => {
        const held = surfaceId === null ? undefined : heldBy(calls, surfaceId)[0];
        const moved = held !== undefined && s.mine !== null && s.mine !== held.chatId;
        return { calls, mine: held?.chatId ?? null, switchedTo: moved ? {} : s.switchedTo };
      },
      refused: () => ({ waiting: false }),
      notice: (s) => s.switchedTo,
      clearNotice: () => ({ switchedTo: null }),
    }),
  }));

const record = (chatId: string, over: Partial<CallRecord> = {}): CallRecord => ({
  callId: 'call',
  kind: 'agent',
  chatId,
  state: 'live',
  surfaceId: ME,
  surfaceKind: 'mobile',
  sessionId: null,
  startedAt: 1,
  rev: 1,
  ...over,
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('draws the surface’s view from each record, the whole set, and an end marked here', () => {
  const s = store();
  const incoming = { callId: 'x', chatId: 'c1', message: 'hi', receivedAt: 1 };
  s.getState().setIncoming(incoming);
  expect(s.getState().incomingCall).toEqual(incoming);
  s.getState().applyCallRecord(record('c1'), ME);
  expect(s.getState().mine).toBe('c1');
  s.getState().markCallEnded('nope', ME);
  expect(s.getState().mine).toBe('c1');
  s.getState().markCallEnded('call', ME);
  expect(s.getState().mine).toBeNull();
  s.getState().setCallSet([record('c2', { rev: 5 })], ME);
  expect(s.getState().mine).toBe('c2');
  // A start the host ended before it began is no longer waited on, and only when it was this surface's.
  for (const surfaceId of ['them', null]) {
    s.getState().applyCallRecord(record('c3', { state: 'ended', rev: 6 }), surfaceId);
    expect(s.getState().waiting).toBe(true);
  }
  s.getState().applyCallRecord(record('c3', { state: 'ended', rev: 7 }), ME);
  expect(s.getState().waiting).toBe(false);
});

it('takes the switch notice down after its cap, once, whatever the new chat does', () => {
  const s = store();
  s.getState().applyCallRecord(record('c1'), ME);
  s.getState().applyCallRecord(record('c2', { rev: 2 }), ME);
  s.getState().applyCallRecord(record('c2', { rev: 3 }), ME);
  expect(s.getState().switchedTo).not.toBeNull();
  expect(vi.getTimerCount()).toBe(1);
  s.setState({ switchedTo: {} });
  vi.advanceTimersByTime(SWITCH_NOTICE_MAX_MS);
  expect(s.getState().switchedTo).not.toBeNull();
  s.getState().applyCallRecord(record('c3', { rev: 4 }), ME);
  vi.advanceTimersByTime(SWITCH_NOTICE_MAX_MS);
  expect(s.getState().switchedTo).toBeNull();
});

it('gives a surface its place among the calls, asking the host through the shared delivery', async () => {
  usePresenceStore.setState({ connection: 'connected' });
  const s = store();
  const surface = createCallSurface({
    surfaceId: () => ME,
    surfaceKind: () => 'mobile',
    store: () => s.getState(),
  });
  expect(surface.id()).toBe(ME);
  surface.request({ op: 'end', callId: 'call' });
  await vi.waitFor(() =>
    expect(wire.sent).toMatchObject([{ type: 'call.command', op: 'end', callId: 'call' }]),
  );
});

it('stops waiting on a call the server refuses to put it on', async () => {
  usePresenceStore.setState({ connection: 'connected' });
  changeFrames.takesChanges(true);
  const s = store();
  const surface = createCallSurface({
    surfaceId: () => ME,
    surfaceKind: () => 'mobile',
    store: () => s.getState(),
  });
  const refuse = async (request: CallRequest): Promise<void> => {
    wire.sent.length = 0;
    surface.request(request);
    await vi.waitFor(() => expect(wire.sent).toHaveLength(1));
    const { id } = wire.sent[0] as { id: string };
    changeFrames.result({ type: 'change.result', id, outcome: 'refused', message: 'over' });
    await vi.advanceTimersByTimeAsync(0);
  };
  await refuse({ op: 'end', callId: 'forged' });
  expect(s.getState().waiting).toBe(true);
  await refuse({ op: 'accept', callId: 'forged' });
  expect(s.getState().waiting).toBe(false);
});

const phone = () => {
  const s = store();
  const surface = createCallSurface({
    surfaceId: () => ME,
    surfaceKind: () => 'mobile',
    store: () => s.getState(),
  });
  return { s, surface };
};

it('gives up a start that no link took in time, and never sends it later', async () => {
  changeFrames.takesChanges(true);
  usePresenceStore.setState({ connection: 'connecting' });
  wire.sent.length = 0;
  const { s, surface } = phone();
  surface.request({ op: 'start', chatId: 'dead-link', kind: 'direct' });
  await vi.advanceTimersByTimeAsync(CALL_REACH_MS - 100);
  expect(s.getState().waiting).toBe(true);
  await vi.advanceTimersByTimeAsync(200);
  expect(s.getState().waiting).toBe(false);
  usePresenceStore.setState({ connection: 'connected' });
  await vi.advanceTimersByTimeAsync(1000);
  expect(wire.sent).toEqual([]);
});

it('sends a start again when the link drops under it and comes back in time', async () => {
  changeFrames.takesChanges(true);
  usePresenceStore.setState({ connection: 'connected' });
  wire.sent.length = 0;
  const { s, surface } = phone();
  surface.request({ op: 'start', chatId: 'blip', kind: 'direct' });
  await vi.waitFor(() => expect(wire.sent).toHaveLength(1));
  changeFrames.dropped();
  await vi.advanceTimersByTimeAsync(1000);
  expect(wire.sent).toHaveLength(2);
  const [first, second] = wire.sent as { id: string }[];
  expect(second!.id).toBe(first!.id);
  changeFrames.result({ type: 'change.result', id: second!.id, outcome: 'done' });
  await vi.advanceTimersByTimeAsync(CALL_REACH_MS);
  expect(s.getState().waiting).toBe(true);
});

it('takes back a start the user hung up on before it left', async () => {
  changeFrames.takesChanges(true);
  usePresenceStore.setState({ connection: 'connecting' });
  wire.sent.length = 0;
  const { s, surface } = phone();
  surface.request({ op: 'start', chatId: 'hung-up', kind: 'direct' });
  await vi.advanceTimersByTimeAsync(100);
  surface.giveUpStart();
  expect(s.getState().waiting).toBe(false);
  usePresenceStore.setState({ connection: 'connected' });
  await vi.advanceTimersByTimeAsync(1000);
  expect(wire.sent).toEqual([]);
});
