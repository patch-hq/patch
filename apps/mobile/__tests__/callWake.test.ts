// lib/callWake.ts — a call push rings nothing by itself: it opens the phone's own link, and
// the phone rings only for a call the host's records show there (spec/15 § Incoming call).

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CallRecord } from '@patch/wire';
import { CALL_RING_MS } from '@patch/wire/call-model';

const ws = { connect: vi.fn(), reconnectNow: vi.fn() };
vi.mock('../src/api/ws', () => ({ getWs: () => ws, resetWs: vi.fn() }));
const openLink = vi.fn(() => true);
vi.mock('../src/lib/bootstrap', () => ({ openLink }));
vi.mock('../src/lib/voiceCall', () => ({ startVoiceCall: vi.fn() }));
const mod = {
  ring: vi.fn(async () => true),
  endRing: vi.fn(async () => undefined),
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
async function push() {
  const { wakeForCall } = await import('../src/lib/callWake');
  const { callSurface } = await import('../src/lib/callSurface');
  void wakeForCall().then(() => (done = true));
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
});

it('a link that slept with the phone is dialled afresh rather than waited on', async () => {
  openLink.mockReturnValue(false);
  const { AppState } = await import('react-native');
  (AppState as { currentState: string }).currentState = 'background';
  await push();
  expect(ws.reconnectNow).toHaveBeenCalledTimes(1);
});

it('the push receiver has no way to ring for a call, and starts the task this app registers', async () => {
  const native = (file: string): string =>
    readFileSync(new URL(`../plugins/native/${file}`, import.meta.url), 'utf8');
  expect(native('PatchMessagingService.kt')).not.toContain('VoiceAudioService.ring(');
  const { CALL_WAKE_TASK } = await import('../src/lib/callWake');
  expect(native('CallWakeTaskService.kt')).toContain(`TASK = "${CALL_WAKE_TASK}"`);
});
