// lib/ringWake.ts — a call or timer push rings nothing by itself: it opens the phone's own
// link, and the phone rings only for what the server shows there (spec/15 § Incoming call,
// spec/16 § Timers and alarms).

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CallRecord, Timer } from '@patch/wire';
import { CALL_RING_MS } from '@patch/wire/call-model';
import type { RingPush } from '../src/lib/ringWake';

const ws = { connect: vi.fn(), reconnectNow: vi.fn() };
vi.mock('../src/api/ws', () => ({ getWs: () => ws, resetWs: vi.fn() }));
const openLink = vi.fn(() => true);
vi.mock('../src/lib/bootstrap', () => ({ openLink }));
vi.mock('../src/lib/voiceCall', () => ({ startVoiceCall: vi.fn() }));
const mod = {
  ring: vi.fn(async () => true),
  endRing: vi.fn(async () => undefined),
  ringTimer: vi.fn(async () => undefined),
  endTimerRing: vi.fn(async () => undefined),
  answeredRing: vi.fn(async () => null),
};
vi.mock('../src/lib/ringModule', () => ({ ringModule: () => mod }));

const ringing: CallRecord = {
  callId: 'c1',
  kind: 'agent',
  chatId: 'chat1',
  state: 'ringing',
  message: 'The build failed',
  surfaceId: null,
  surfaceKind: null,
  sessionId: null,
  startedAt: 1,
  rev: 1,
};

let done: boolean;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  openLink.mockReturnValue(true);
  vi.useFakeTimers();
  done = false;
});
afterEach(() => vi.useRealTimers());

/** A push arrives; the task runs until it is waiting on the link. */
async function push(data: RingPush = { kind: 'call' }) {
  const { wakeForRing } = await import('../src/lib/ringWake');
  const { callSurface } = await import('../src/lib/callSurface');
  await import('@patch/client');
  openLink.mockClear();
  void wakeForRing(data).then(() => (done = true));
  await vi.waitFor(() => expect(openLink).toHaveBeenCalled());
  await vi.advanceTimersByTimeAsync(0);
  return callSurface;
}

it('a forged call push never rings: no host has the call, and the wait ends with the longest ring', async () => {
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const surface = await push();
  surface.apply({ records: [] });
  await vi.advanceTimersByTimeAsync(CALL_RING_MS - 1000);
  expect(done).toBe(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(done).toBe(true);
  expect(mod.ring).not.toHaveBeenCalled();
  expect(warned).toHaveBeenCalledWith(expect.stringContaining('no host has a call ringing'));
});

it('a real call rings the moment its record arrives, in the record’s words, and holds the link until it is over', async () => {
  const surface = await push();
  expect(mod.ring).not.toHaveBeenCalled();
  surface.apply({ records: [ringing] });
  expect(mod.ring).toHaveBeenCalledWith(
    expect.objectContaining({ callId: 'c1', chatId: 'chat1', reason: 'The build failed' }),
  );
  const { callCommands } = await import('@patch/client');
  const asked = vi.spyOn(callCommands, 'request').mockImplementation(() => undefined);
  surface.decline('c1');
  expect(asked).toHaveBeenCalledWith({ op: 'end', callId: 'c1' });
  await vi.advanceTimersByTimeAsync(0);
  expect(done).toBe(false);
  surface.apply({ record: { ...ringing, state: 'ended', endReason: 'declined', rev: 2 } });
  await vi.advanceTimersByTimeAsync(0);
  expect(done).toBe(true);
  expect(mod.endRing).toHaveBeenCalledWith('c1');
});

it('told a ring is over while it still rings here, asks the server on a new link, and stops only on its word', async () => {
  const surface = await push();
  surface.apply({ records: [ringing] });
  const { wakeForRing } = await import('../src/lib/ringWake');
  const told = vi.fn();
  void wakeForRing({ kind: 'call_ended' }).then(told);
  await vi.waitFor(() => expect(ws.reconnectNow).toHaveBeenCalledTimes(1));
  surface.apply({ records: [ringing] });
  await vi.advanceTimersByTimeAsync(0);
  expect(mod.endRing).not.toHaveBeenCalled();
  surface.apply({ records: [] });
  await vi.advanceTimersByTimeAsync(0);
  expect(mod.endRing).toHaveBeenCalledWith('c1');
  expect(told).toHaveBeenCalled();
});

it('told a ring is over when nothing rings here, leaves the link alone', async () => {
  const { wakeForRing } = await import('../src/lib/ringWake');
  await wakeForRing({ kind: 'call_ended' });
  expect(openLink).not.toHaveBeenCalled();
  expect(ws.reconnectNow).not.toHaveBeenCalled();
});

it('a link that slept with the phone is dialled afresh rather than waited on', async () => {
  openLink.mockReturnValue(false);
  const { AppState } = await import('react-native');
  (AppState as { currentState: string }).currentState = 'background';
  await push();
  expect(ws.reconnectNow).toHaveBeenCalledTimes(1);
});

const timer = (state: Timer['state']): Timer => ({
  id: 't1',
  label: 'Eggs',
  kind: 'timer',
  endsAt: 1,
  totalMs: 1000,
  state,
});
/** The server's greeting, or a change in its timers. */
async function serverHas(...timers: Timer[]): Promise<void> {
  const { useTimersStore } = await import('@patch/client');
  useTimersStore.getState().apply(timers);
  await vi.advanceTimersByTimeAsync(0);
}

it('a forged timer push never rings: the server’s timer is not going off', async () => {
  await push({ kind: 'timer', timerId: 't1' });
  await serverHas(timer('running'));
  await vi.waitFor(() => expect(done).toBe(true));
  expect(mod.ringTimer).not.toHaveBeenCalled();
});

it('a timer going off rings once the server says so, in the server’s words', async () => {
  await push({ kind: 'timer', timerId: 't1' });
  expect(mod.ringTimer).not.toHaveBeenCalled();
  await serverHas(timer('ringing'));
  await vi.waitFor(() => expect(done).toBe(true));
  expect(mod.ringTimer).toHaveBeenCalledWith('t1', 'Timer', 'Eggs is done');
});

it('a forged end leaves a timer ringing; a real one takes it down', async () => {
  await push({ kind: 'timer', timerId: 't1' });
  await serverHas(timer('ringing'));
  await vi.waitFor(() => expect(done).toBe(true));
  expect(mod.endTimerRing).not.toHaveBeenCalled();
  await push({ kind: 'timer', timerId: 't1' });
  await serverHas();
  await vi.waitFor(() => expect(mod.endTimerRing).toHaveBeenCalledWith('t1'));
});

it('a timer push changes nothing when the server cannot be asked, and says so', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await push({ kind: 'timer', timerId: 't1' });
  await vi.advanceTimersByTimeAsync(CALL_RING_MS);
  await vi.waitFor(() => expect(done).toBe(true));
  expect(mod.ringTimer).not.toHaveBeenCalled();
  expect(mod.endTimerRing).not.toHaveBeenCalled();
  expect(logged).toHaveBeenCalledWith(expect.stringContaining('did not answer'));
});

it('with the app on screen and its link up, the timers it already holds are the answer', async () => {
  openLink.mockReturnValue(false);
  const { AppState } = await import('react-native');
  (AppState as { currentState: string }).currentState = 'active';
  await serverHas(timer('ringing'));
  await push({ kind: 'timer', timerId: 't1' });
  await vi.waitFor(() => expect(mod.ringTimer).toHaveBeenCalledTimes(1));
  expect(ws.reconnectNow).not.toHaveBeenCalled();
});

it('the push receiver has no way to start or stop a ring, and starts the task this app registers', async () => {
  const native = (file: string): string =>
    readFileSync(new URL(`../plugins/native/${file}`, import.meta.url), 'utf8');
  expect(native('PatchMessagingService.kt')).not.toMatch(/VoiceAudioService|TimerRingNotification/);
  const { RING_WAKE_TASK } = await import('../src/lib/ringWake');
  expect(native('RingWakeTaskService.kt')).toContain(`TASK = "${RING_WAKE_TASK}"`);
});
