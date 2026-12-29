import { beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.fn();
const pushError = vi.fn();
vi.mock('react-native', () => ({
  Platform: { OS: 'android' },
  NativeModules: { PatchMediaKey: { send: (a: string) => send(a) } },
}));
vi.mock('../src/stores/uiStore', () => ({
  useUiStore: { getState: () => ({ pushError }) },
}));

const voice = vi.hoisted(() => ({ callPaused: null as string | null }));
vi.mock('../src/stores/voiceStore', () => ({ useVoiceStore: { getState: () => voice } }));

import { handlePhoneControl, runPhoneCommand } from '../src/lib/phoneControl';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('phone control', () => {
  it('sends a media key', async () => {
    send.mockResolvedValue(undefined);
    await runPhoneCommand({ kind: 'media', action: 'next' });
    expect(send).toHaveBeenCalledWith('next');
  });

  it('sends no key while a call is paused: Android would give it to the call', async () => {
    voice.callPaused = 'user';
    handlePhoneControl({ kind: 'media', action: 'play' });
    voice.callPaused = null;
    await vi.waitFor(() => expect(pushError).toHaveBeenCalled());
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    { kind: 'podcast', url: 'https://example.com/ep' },
    { kind: 'install', apkUrl: 'https://example.com/a.apk', label: 'x' },
  ] as const)('refuses $kind from a server that still relays it', async (command) => {
    handlePhoneControl(command);
    await vi.waitFor(() => expect(pushError).toHaveBeenCalled());
    expect(send).not.toHaveBeenCalled();
  });

  it('shows a failure to the user instead of swallowing it', async () => {
    send.mockRejectedValue(new Error('no key'));
    handlePhoneControl({ kind: 'media', action: 'play' });
    await vi.waitFor(() => expect(pushError).toHaveBeenCalled());
    expect(pushError.mock.calls[0]![1]).toEqual({ detail: new Error('no key') });
  });
});
