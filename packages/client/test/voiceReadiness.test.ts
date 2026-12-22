import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { usePresenceStore, usePreferencesStore, voiceGap } from '../src/index.js';

const host = (kokoro: boolean) => ({
  hostName: 'the Mac',
  voiceLocal: { whisper: true, parakeet: true, kokoro },
});

beforeEach(() => {
  usePreferencesStore.setState(usePreferencesStore.getInitialState(), true);
  usePresenceStore.setState(usePresenceStore.getInitialState(), true);
});

describe('voiceGap', () => {
  const alert = { feature: 'spoken-alert' } as const;
  const hosts = {
    a: { hostId: 'a', online: true, host: host(false) },
    b: { hostId: 'b', online: true, host: host(true) },
    c: { hostId: 'c', online: false, host: host(false) },
    d: { hostId: 'd', online: true, host: null },
  };

  it('is not a gap until the preferences have loaded: the host decides', () => {
    usePresenceStore.setState({ hosts } as never);
    expect(voiceGap(alert)).toBeNull();
  });

  it('asks every online host that has reported, or only the one named', () => {
    usePreferencesStore.setState({ preferences: DEFAULT_SHARED_SETTINGS });
    usePresenceStore.setState({ hosts } as never);
    expect(voiceGap(alert)?.message).toMatch(/speech voice/);
    expect(voiceGap(alert, 'b')).toBeNull();
    expect(voiceGap(alert, 'd')).toBeNull();
  });
});
