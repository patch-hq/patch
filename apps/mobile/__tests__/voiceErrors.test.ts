import { beforeEach, describe, expect, it, vi } from 'vitest';

const { granted, ensurePermission, openSettings, push } = vi.hoisted(() => ({
  granted: vi.fn(),
  ensurePermission: vi.fn(),
  openSettings: vi.fn(),
  push: vi.fn(),
}));
vi.mock('react-native', async (orig) => ({
  ...(await orig<object>()),
  Linking: { openSettings },
}));
vi.mock('expo-router', () => ({ router: { push } }));
vi.mock('expo-audio', () => ({
  getRecordingPermissionsAsync: async () => ({ granted: granted() }),
}));
vi.mock('../src/lib/permissionGate', () => ({ ensurePermission }));

import { useUiStore } from '../src/stores/uiStore';
import { pushVoiceError } from '../src/lib/voiceErrors';
import { toastText } from './helpers/errorTitle';

const latest = () => useUiStore.getState().errors.at(-1)!;

beforeEach(() => {
  useUiStore.setState({ errors: [] });
  vi.clearAllMocks();
});

describe('pushVoiceError', () => {
  it('toasts the table sentence and never the host message', () => {
    pushVoiceError({ code: 'auth_failed', message: 'voice token: signature mismatch' });
    expect(toastText(latest())).toBe(
      'Voice couldn’t start: Try again. If it keeps happening, report it.',
    );
  });

  it('Report a problem opens the report page', () => {
    pushVoiceError({ code: 'sdk_error', message: 'x' });
    latest().action!.run();
    expect(push).toHaveBeenCalledWith('/settings/report');
  });

  it('the microphone action asks for the permission when it is not granted', async () => {
    granted.mockReturnValue(false);
    pushVoiceError({ code: 'mic_silent', message: 'silence' });
    latest().action!.run();
    await vi.waitFor(() => expect(ensurePermission).toHaveBeenCalledWith('microphone'));
    expect(openSettings).not.toHaveBeenCalled();
  });

  it('the microphone action opens the phone’s settings when it is granted', async () => {
    granted.mockReturnValue(true);
    pushVoiceError({ code: 'mic_silent', message: 'silence' });
    latest().action!.run();
    await vi.waitFor(() => expect(openSettings).toHaveBeenCalled());
    expect(ensurePermission).not.toHaveBeenCalled();
  });
});
