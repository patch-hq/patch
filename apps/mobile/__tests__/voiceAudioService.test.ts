// lib/voiceAudioService.ts — JS bridge to the PatchVoiceAudioService native
// module. The Kotlin implementation under android/ cannot run under Node;
// this is the pure-JS bridge layer that decides WHETHER to call it, and it
// IS fully testable by faking Platform.OS + NativeModules the way the app's
// own `getModule()` reads them.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Platform, NativeModules } from 'react-native';

beforeEach(() => {
  Platform.OS = 'test';
  delete NativeModules['PatchVoiceAudioService'];
});

describe('voiceAudioService — non-Android is a no-op', () => {
  it('startVoiceAudioService no-ops off-Android', async () => {
    const { startVoiceAudioService } = await import('../src/lib/voiceAudioService');
    await expect(
      startVoiceAudioService('chat', { mode: 'call', muted: false, transientFocus: false }),
    ).resolves.toBeUndefined();
  });

  it('stopVoiceAudioService no-ops off-Android', async () => {
    const { stopVoiceAudioService } = await import('../src/lib/voiceAudioService');
    await expect(stopVoiceAudioService()).resolves.toBeUndefined();
  });
});

describe('voiceAudioService — Android, module missing (NO FALLBACK)', () => {
  it('start throws when the native module is not registered', async () => {
    Platform.OS = 'android';
    const { startVoiceAudioService } = await import('../src/lib/voiceAudioService');
    await expect(
      startVoiceAudioService('chat', { mode: 'call', muted: false, transientFocus: false }),
    ).rejects.toThrow(/native module missing/);
  });

  it('stop throws when the native module is not registered', async () => {
    Platform.OS = 'android';
    const { stopVoiceAudioService } = await import('../src/lib/voiceAudioService');
    await expect(stopVoiceAudioService()).rejects.toThrow(/native module missing/);
  });
});

describe('voiceAudioService — Android, module present', () => {
  it('start forwards the chat name to the native start()', async () => {
    Platform.OS = 'android';
    const start = vi.fn(async () => undefined);
    NativeModules['PatchVoiceAudioService'] = { start, stop: vi.fn(async () => undefined) };
    const { startVoiceAudioService } = await import('../src/lib/voiceAudioService');
    await startVoiceAudioService('Manager', {
      mode: 'hands-free',
      muted: false,
      transientFocus: false,
    });
    // The notification names the mode it is running in (spec/15 § Voice tab).
    expect(start).toHaveBeenCalledWith('Manager', 'hands-free', false, false);
  });

  it('start forwards a null chat name', async () => {
    Platform.OS = 'android';
    const start = vi.fn(async () => undefined);
    NativeModules['PatchVoiceAudioService'] = { start, stop: vi.fn(async () => undefined) };
    const { startVoiceAudioService } = await import('../src/lib/voiceAudioService');
    await startVoiceAudioService(null, { mode: 'call', muted: false, transientFocus: true });
    // A call answered on its own for an agent takes transient focus.
    expect(start).toHaveBeenCalledWith(null, 'call', false, true);
  });

  it('update re-renders the notification for a session already running', async () => {
    Platform.OS = 'android';
    const update = vi.fn(async () => undefined);
    NativeModules['PatchVoiceAudioService'] = {
      start: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      update,
    };
    const { updateVoiceAudioService } = await import('../src/lib/voiceAudioService');
    await updateVoiceAudioService('Manager', {
      mode: 'call',
      muted: true,
      paused: false,
      transientFocus: false,
      cost: '≈ $0.02',
    });
    // The notification prints the cost beside the call.
    expect(update).toHaveBeenCalledWith('Manager', 'call', true, false, false, '≈ $0.02');
  });

  it('update carries a pause to the service, which releases the audio', async () => {
    Platform.OS = 'android';
    const update = vi.fn(async () => undefined);
    NativeModules['PatchVoiceAudioService'] = {
      start: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      update,
    };
    const { updateVoiceAudioService } = await import('../src/lib/voiceAudioService');
    await updateVoiceAudioService('Manager', {
      mode: 'hands-free',
      muted: false,
      paused: true,
      transientFocus: true,
      cost: null,
    });
    expect(update).toHaveBeenCalledWith('Manager', 'hands-free', false, true, true, null);
  });

  it('stop calls the native stop()', async () => {
    Platform.OS = 'android';
    const stop = vi.fn(async () => undefined);
    NativeModules['PatchVoiceAudioService'] = { start: vi.fn(async () => undefined), stop };
    const { stopVoiceAudioService } = await import('../src/lib/voiceAudioService');
    await stopVoiceAudioService();
    expect(stop).toHaveBeenCalled();
  });
});
