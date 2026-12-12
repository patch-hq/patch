import { beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.fn();
const openURL = vi.fn();
const pushError = vi.fn();
const startActivityAsync = vi.fn();
const downloadAsync = vi.fn();

vi.mock('react-native', () => ({
  Platform: { OS: 'android' },
  NativeModules: { PatchMediaKey: { send: (a: string) => send(a) } },
  Linking: { openURL: (u: string) => openURL(u) },
}));
vi.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  downloadAsync: (...a: unknown[]) => downloadAsync(...a),
  getContentUriAsync: async (u: string) => `content://${u}`,
}));
vi.mock('expo-intent-launcher', () => ({
  startActivityAsync: (...a: unknown[]) => startActivityAsync(...a),
}));
vi.mock('../src/stores/uiStore', () => ({
  useUiStore: { getState: () => ({ pushError }) },
}));

import { handlePhoneControl, runPhoneCommand } from '../src/lib/phoneControl';

beforeEach(() => vi.clearAllMocks());

describe('phone control', () => {
  it('sends a media key', async () => {
    send.mockResolvedValue(undefined);
    await runPhoneCommand({ kind: 'media', action: 'next' });
    expect(send).toHaveBeenCalledWith('next');
  });

  it('opens a podcast link', async () => {
    openURL.mockResolvedValue(true);
    await runPhoneCommand({ kind: 'podcast', url: 'https://example.com/ep' });
    expect(openURL).toHaveBeenCalledWith('https://example.com/ep');
  });

  it('downloads an APK and opens the installer', async () => {
    downloadAsync.mockResolvedValue({ status: 200 });
    startActivityAsync.mockResolvedValue({});
    await runPhoneCommand({
      kind: 'install',
      apkUrl: 'https://example.com/a.apk',
      label: 'My app',
    });
    expect(startActivityAsync).toHaveBeenCalledWith(
      'android.intent.action.VIEW',
      expect.objectContaining({ type: 'application/vnd.android.package-archive' }),
    );
  });

  it('refuses an APK download that is not HTTP 200', async () => {
    downloadAsync.mockResolvedValue({ status: 404 });
    await expect(
      runPhoneCommand({ kind: 'install', apkUrl: 'https://example.com/a.apk', label: 'x' }),
    ).rejects.toThrow('HTTP 404');
    expect(startActivityAsync).not.toHaveBeenCalled();
  });

  it('shows a failure to the user instead of swallowing it', async () => {
    send.mockRejectedValue(new Error('no key'));
    handlePhoneControl({ kind: 'media', action: 'play' });
    await vi.waitFor(() => expect(pushError).toHaveBeenCalled());
    expect(pushError.mock.calls[0]![1]).toEqual({ detail: new Error('no key') });
  });
});
