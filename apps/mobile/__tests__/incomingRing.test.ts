// lib/incomingRing.ts — the app's side of an agent's call ringing natively
// (spec/15 § Incoming call): the ring the host's records show is handed to the
// native ringer and stopped when the records stop showing it; Answer and
// Decline from the ring start or decline the call; a call answered on its own
// never rings.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountPreferences } from '@patch/wire';

const startVoiceCall = vi.fn();
vi.mock('../src/lib/voiceCall', () => ({ startVoiceCall }));
const decline = vi.fn();
vi.mock('../src/lib/callSurface', () => ({ callSurface: { decline } }));

const mod = {
  ring: vi.fn(async () => true),
  endRing: vi.fn(async () => undefined),
  answeredRing: vi.fn(async (): Promise<unknown> => null),
  canRingFullScreen: vi.fn(async () => false),
  openFullScreenSettings: vi.fn(async () => undefined),
};

let emit: (payload: unknown) => void = () => undefined;

// Modules are reset per test, so react-native is taken fresh: the same instance
// the module under test will import.
let rn: typeof import('react-native');

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  rn = await import('react-native');
  rn.Platform.OS = 'android';
  rn.NativeModules['PatchVoiceAudioService'] = mod;
  vi.spyOn(rn.NativeEventEmitter.prototype, 'addListener').mockImplementation((event, cb) => {
    if (event === 'PatchIncomingCall') emit = cb as (p: unknown) => void;
    return { remove: vi.fn() } as never;
  });
});

afterEach(() => {
  delete rn.NativeModules['PatchVoiceAudioService'];
  rn.Platform.OS = 'test';
});

async function start() {
  const ring = await import('../src/lib/incomingRing');
  const { useVoiceStore } = await import('../src/stores/voiceStore');
  const { useChatStore } = await import('@patch/client');
  useVoiceStore.getState().setIncoming(null);
  ring.startIncomingRing();
  return { ring, useVoiceStore, useChatStore };
}

const call = { callId: 'c1', chatId: 'chat1', message: 'The build failed', receivedAt: 1 };

describe('startIncomingRing', () => {
  it('rings natively for a call the records show, named for its chat, with the reason', async () => {
    const { useVoiceStore } = await start();
    useVoiceStore.getState().setIncoming(call);
    expect(mod.ring).toHaveBeenCalledWith(
      expect.objectContaining({ callId: 'c1', chatId: 'chat1', reason: 'The build failed' }),
    );
    expect(typeof (mod.ring.mock.calls[0] as unknown[])[0]).toBe('object');
  });

  it('a call the records showed before it started rings, and starting twice makes one bridge', async () => {
    const { ring, useVoiceStore } = await start();
    ring.stopIncomingRing();
    useVoiceStore.getState().setIncoming(call);
    expect(mod.ring).not.toHaveBeenCalled();
    ring.startIncomingRing();
    ring.startIncomingRing();
    expect(mod.ring).toHaveBeenCalledTimes(1);
  });

  it('a call with no reason rings with none', async () => {
    const { useVoiceStore } = await start();
    useVoiceStore.getState().setIncoming({ ...call, message: undefined });
    expect(mod.ring.mock.calls[0]![0]).not.toHaveProperty('reason');
  });

  it('stops the native ring when the records stop showing it', async () => {
    const { useVoiceStore } = await start();
    useVoiceStore.getState().setIncoming(call);
    useVoiceStore.getState().setIncoming(null);
    expect(mod.endRing).toHaveBeenCalledWith('c1');
  });

  it('the same call shown again does not ring again', async () => {
    const { useVoiceStore } = await start();
    useVoiceStore.getState().setIncoming(call);
    useVoiceStore.getState().setIncoming({ ...call, receivedAt: 2 });
    expect(mod.ring).toHaveBeenCalledTimes(1);
  });

  it('a call its host says to answer rings instead while this phone’s setting is off, and stops', async () => {
    const { useVoiceStore } = await start();
    useVoiceStore.getState().setIncoming({ ...call, autoAnswer: true });
    expect(startVoiceCall).not.toHaveBeenCalled();
    expect(mod.ring).toHaveBeenCalledTimes(1);
    useVoiceStore.getState().setIncoming(null);
    expect(mod.endRing).toHaveBeenCalledWith('c1');
  });

  it('a call answered on its own never rings: it opens in hands-free, once', async () => {
    const { useVoiceStore } = await start();
    const { usePreferencesStore } = await import('@patch/client');
    usePreferencesStore.setState({
      preferences: { agentCallAutoAnswer: true } as AccountPreferences,
    });
    useVoiceStore.getState().setIncoming({ ...call, autoAnswer: true });
    useVoiceStore.getState().setIncoming({ ...call, autoAnswer: true, receivedAt: 2 });
    expect(mod.ring).not.toHaveBeenCalled();
    expect(startVoiceCall).toHaveBeenCalledTimes(1);
    expect(startVoiceCall).toHaveBeenCalledWith('chat1', 'hands-free', {
      answers: 'c1',
      callReason: 'The build failed',
    });
    useVoiceStore.getState().setIncoming(null);
    expect(mod.endRing).not.toHaveBeenCalled();
  });

  it('a call to be answered on its own rings while Patch is not on screen', async () => {
    const { useVoiceStore } = await start();
    const { usePreferencesStore } = await import('@patch/client');
    usePreferencesStore.setState({
      preferences: { agentCallAutoAnswer: true } as AccountPreferences,
    });
    (rn.AppState as { currentState: string }).currentState = 'background';
    useVoiceStore.getState().setIncoming({ ...call, autoAnswer: true });
    expect(startVoiceCall).not.toHaveBeenCalled();
    expect(mod.ring).toHaveBeenCalledTimes(1);
  });

  it('Answer on the native ring starts the call on its chat, answering it', async () => {
    await start();
    emit({ action: 'answer', callId: 'c1', chatId: 'chat1', title: 'Deploy', reason: 'why' });
    expect(startVoiceCall).toHaveBeenCalledWith('chat1', 'call', {
      answers: 'c1',
      callReason: 'why',
    });
  });

  it('Decline on the native ring declines it for every device', async () => {
    await start();
    emit({ action: 'decline', callId: 'c1', chatId: 'chat1', title: 'Deploy' });
    expect(decline).toHaveBeenCalledWith('c1');
    expect(startVoiceCall).not.toHaveBeenCalled();
  });

  it('a ring answered before the app was running is answered when it starts', async () => {
    mod.answeredRing.mockResolvedValueOnce({
      action: 'answer',
      callId: 'c9',
      chatId: 'chat9',
      title: 'Deploy',
    });
    await start();
    await vi.waitFor(() =>
      expect(startVoiceCall).toHaveBeenCalledWith('chat9', 'call', { answers: 'c9' }),
    );
  });

  it('a failure to ring is reported, not swallowed', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mod.ring.mockRejectedValueOnce(new Error('refused'));
    const { useVoiceStore } = await start();
    useVoiceStore.getState().setIncoming(call);
    await vi.waitFor(() =>
      expect(logged).toHaveBeenCalledWith('incoming call: could not ring:', 'refused'),
    );
  });

  it('off Android there is nothing to ring', async () => {
    rn.Platform.OS = 'test';
    const ring = await import('../src/lib/incomingRing');
    expect(() => ring.startIncomingRing()).not.toThrow();
    const { canRingFullScreen } = await import('../src/lib/ringModule');
    await expect(canRingFullScreen()).resolves.toBe(true);
  });

  it('on Android with the module missing it throws (no fallback)', async () => {
    delete rn.NativeModules['PatchVoiceAudioService'];
    const { startIncomingRing } = await import('../src/lib/incomingRing');
    expect(() => startIncomingRing()).toThrow(/native module missing/);
  });
});

describe('full-screen ringing', () => {
  it('asks the phone whether it may ring full screen, and opens its page', async () => {
    const { canRingFullScreen, openFullScreenSettings } = await import('../src/lib/ringModule');
    await expect(canRingFullScreen()).resolves.toBe(false);
    await openFullScreenSettings();
    expect(mod.openFullScreenSettings).toHaveBeenCalled();
  });
});
