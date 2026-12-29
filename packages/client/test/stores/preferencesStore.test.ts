import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import {
  acceptOffer,
  addressWordOrNull,
  anyProviderConnected,
  api,
  configureClient,
  providerConnectedForModel,
  requirePreferences,
  sameValue,
  usePreference,
  usePreferencesStore,
  type AccountPreferences,
  type SettingsResponse,
  type SharedState,
} from '../../src/index.js';
import { memory, platformBase, toasts } from '../memory.js';

const settings = vi.spyOn(api, 'settings');
const setPreferences = vi.spyOn(api, 'setPreferences');

const shared = (version: number, addressWord: string): SharedState =>
  ({
    version,
    settings: { ...DEFAULT_SHARED_SETTINGS, addressWord },
    secrets: {},
    hosts: [],
  }) as never;

const response = (version: number, addressWord: string): SettingsResponse => {
  const { settings: preferences, ...rest } = shared(version, addressWord);
  return { devices: [], push: { tokenCount: 0 }, preferences, shared: rest } as never;
};

beforeEach(() => {
  configureClient(platformBase);
  usePreferencesStore.getState().forget();
  memory.clear();
  vi.clearAllMocks();
});

describe('load', () => {
  it('keeps the whole payload, the devices and push included', async () => {
    settings.mockResolvedValueOnce(response(1, 'patch'));
    await usePreferencesStore.getState().load();
    const s = usePreferencesStore.getState();
    expect(s).toMatchObject({ error: null, details: { devices: [] } });
    expect(s.preferences?.addressWord).toBe('patch');
    expect(addressWordOrNull()).toBe('patch');
  });

  it('a read older than a push already applied keeps the pushed state', async () => {
    let answer!: (r: SettingsResponse) => void;
    settings.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const slow = usePreferencesStore.getState().load();
    usePreferencesStore.getState().apply(shared(3, 'pushed'));
    answer(response(2, 'stale'));
    await slow;

    const s = usePreferencesStore.getState();
    expect(s.shared?.version).toBe(3);
    expect(s.preferences?.addressWord).toBe('pushed');
  });

  it('a read still out when a save is answered keeps the saved preferences', async () => {
    let answer!: (r: SettingsResponse) => void;
    settings.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const slow = usePreferencesStore.getState().load();
    const preferences = { ...DEFAULT_SHARED_SETTINGS, addressWord: 'saved' };
    setPreferences.mockResolvedValueOnce({ preferences });
    await usePreferencesStore.getState().update({ addressWord: 'saved' });
    answer(response(1, 'before the save'));
    await slow;

    const s = usePreferencesStore.getState();
    expect(s.preferences?.addressWord).toBe('saved');
    expect(s.shared?.version).toBe(1);
    expect(s.details).toMatchObject({ devices: [] });
  });

  it('a newer read replaces the held state, and a push older than it is ignored', async () => {
    usePreferencesStore.getState().apply(shared(1, 'old'));
    settings.mockResolvedValueOnce(response(2, 'new'));
    await usePreferencesStore.getState().load();
    usePreferencesStore.getState().apply(shared(1, 'older'));
    const s = usePreferencesStore.getState();
    expect(s.shared?.version).toBe(2);
    expect(s.preferences?.addressWord).toBe('new');
  });

  it('a response that carries no shared state still loads the preferences', async () => {
    const { shared: _shared, ...bare } = response(1, 'bare');
    settings.mockResolvedValueOnce(bare);
    await usePreferencesStore.getState().load();
    expect(usePreferencesStore.getState()).toMatchObject({ shared: null });
    expect(usePreferencesStore.getState().preferences).not.toBeNull();
  });

  it('says a failure rather than presenting the defaults as the account’s', async () => {
    settings.mockRejectedValueOnce(new Error('HTTP 502'));
    await usePreferencesStore.getState().load();
    expect(usePreferencesStore.getState()).toMatchObject({ preferences: null, error: 'HTTP 502' });
    expect(addressWordOrNull()).toBeNull();

    settings.mockResolvedValueOnce({ devices: [] } as never);
    await usePreferencesStore.getState().load();
    expect(usePreferencesStore.getState().error).toBe('server returned no account preferences');
  });
});

describe('across starts', () => {
  const coldStart = async (): Promise<typeof import('../../src/index.js')> => {
    vi.resetModules();
    (await import('../../src/platform.js')).configureClient(platformBase);
    return import('../../src/index.js');
  };

  it('keeps the last answer, so a start without the server has the account’s settings', async () => {
    settings.mockResolvedValueOnce(response(4, 'kept'));
    await usePreferencesStore.getState().load();

    const next = await coldStart();
    const s = next.usePreferencesStore.getState();
    expect(s.preferences?.addressWord).toBe('kept');
    expect(s.shared?.version).toBe(4);
  });

  it('a failed refresh with kept settings keeps them and raises no toast', async () => {
    settings.mockResolvedValueOnce(response(4, 'kept'));
    await usePreferencesStore.getState().load();
    const next = await coldStart();

    toasts.reset();
    vi.spyOn(next.api, 'settings').mockRejectedValueOnce(new Error('offline'));
    await next.usePreferencesStore.getState().load();
    expect(next.usePreferencesStore.getState()).toMatchObject({ error: 'offline' });
    expect(next.requirePreferences().addressWord).toBe('kept');
    expect(toasts.errors).toHaveLength(0);
  });

  it('a kept version holds against an older answer', async () => {
    settings.mockResolvedValueOnce(response(5, 'kept'));
    await usePreferencesStore.getState().load();
    const next = await coldStart();
    vi.spyOn(next.api, 'settings').mockResolvedValueOnce(response(4, 'older'));
    await next.usePreferencesStore.getState().load();
    expect(next.requirePreferences().addressWord).toBe('kept');
  });

  it('a copy that cannot be read is said so and dropped', async () => {
    memory.set('patch.settings.last.v1', '{not json');
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const next = await coldStart();
    expect(next.usePreferencesStore.getState().preferences).toBeNull();
    expect(error).toHaveBeenCalledOnce();
    expect(memory.has('patch.settings.last.v1')).toBe(false);
  });

  it('a copy with nothing in it is said so and dropped', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const copy of ['null', '{}']) {
      memory.set('patch.settings.last.v1', copy);
      expect((await coldStart()).usePreferencesStore.getState().preferences).toBeNull();
    }
    expect(error).toHaveBeenCalledTimes(2);
  });

  it('a copy without shared state keeps the preferences it has', async () => {
    memory.set('patch.settings.last.v1', JSON.stringify({ preferences: DEFAULT_SHARED_SETTINGS }));
    const next = await coldStart();
    expect(next.usePreferencesStore.getState()).toMatchObject({
      preferences: DEFAULT_SHARED_SETTINGS,
      shared: null,
    });
  });

  it('forgetting the account drops its settings from storage too', async () => {
    settings.mockResolvedValueOnce(response(1, 'mine'));
    await usePreferencesStore.getState().load();
    expect(memory.has('patch.settings.last.v1')).toBe(true);
    usePreferencesStore.getState().forget();
    expect(memory.has('patch.settings.last.v1')).toBe(false);
    expect((await coldStart()).usePreferencesStore.getState().preferences).toBeNull();
  });

  it('reading a preference before any answer throws', () => {
    expect(() => requirePreferences()).toThrow('before they loaded');
  });

  it('a component reading a preference before any answer throws', () => {
    const Probe = () =>
      createElement(
        'i',
        null,
        usePreference((p) => p.addressWord),
      );
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => act(() => void create(createElement(Probe)))).toThrow('before they loaded');
    error.mockRestore();
  });
});

describe('a read that never answers', () => {
  it('is replaced by Retry, and its late answer writes nothing', async () => {
    let late!: (r: SettingsResponse) => void;
    settings.mockReturnValueOnce(new Promise((yes) => (late = yes)));
    const stuck = usePreferencesStore.getState().load();
    // Another caller joins it; Retry does not.
    void usePreferencesStore.getState().load();
    expect(settings).toHaveBeenCalledTimes(1);
    settings.mockResolvedValueOnce(response(1, 'second'));
    await usePreferencesStore.getState().retry();
    expect(settings).toHaveBeenCalledTimes(2);
    expect(requirePreferences().addressWord).toBe('second');
    late(response(1, 'first'));
    await stuck;
    expect(requirePreferences().addressWord).toBe('second');
  });

  it('writes nothing for an account that has left', async () => {
    let late!: (r: SettingsResponse) => void;
    settings.mockReturnValueOnce(new Promise((yes) => (late = yes)));
    const stuck = usePreferencesStore.getState().load();
    usePreferencesStore.getState().forget();
    late(response(1, 'theirs'));
    await stuck;
    expect(usePreferencesStore.getState().preferences).toBeNull();
  });
});

describe('a failed load', () => {
  it('holds the reason, raises no toast, and loads again on the next try', async () => {
    settings.mockRejectedValueOnce(new Error('offline'));
    await usePreferencesStore.getState().load();
    expect(usePreferencesStore.getState().error).toBe('offline');
    expect(toasts.errors).toHaveLength(0);
    settings.mockResolvedValueOnce(response(1, 'back'));
    await usePreferencesStore.getState().load();
    expect(requirePreferences().addressWord).toBe('back');
    expect(usePreferencesStore.getState().error).toBeNull();
  });
});

describe('update', () => {
  it('rejects when the server answers without the value that was sent', async () => {
    setPreferences.mockResolvedValueOnce({ preferences: DEFAULT_SHARED_SETTINGS });
    await expect(
      usePreferencesStore.getState().update({ meetingTranscriptionModel: 'x' }),
    ).rejects.toThrow('did not save meetingTranscriptionModel');
  });

  it('settles on the committed preferences when they match', async () => {
    const preferences = { ...DEFAULT_SHARED_SETTINGS, meetingTranscriptionModel: 'x' };
    setPreferences.mockResolvedValueOnce({ preferences });
    await usePreferencesStore.getState().update({ meetingTranscriptionModel: 'x' });
    expect(requirePreferences().meetingTranscriptionModel).toBe('x');
  });

  it('accepts a nested value the server returns in its own key order, and rejects one that changed', async () => {
    const sent = { b: { y: 1, x: [1, { q: 1, p: 2 }] }, a: 1 } as never;
    const returned = { a: 1, b: { x: [1, { p: 2, q: 1 }], y: 1 } } as never;
    setPreferences.mockResolvedValueOnce({
      preferences: { ...DEFAULT_SHARED_SETTINGS, voiceAgent: returned },
    });
    await usePreferencesStore.getState().update({ voiceAgent: sent });
    expect(requirePreferences().voiceAgent).toEqual(returned);

    setPreferences.mockResolvedValueOnce({
      preferences: { ...DEFAULT_SHARED_SETTINGS, voiceAgent: { a: 2 } as never },
    });
    await expect(
      usePreferencesStore.getState().update({ voiceAgent: { a: 1 } as never }),
    ).rejects.toThrow('did not save voiceAgent');
  });

  it('compares values by content', () => {
    expect(sameValue([1], [1, 2])).toBe(false);
    expect(sameValue([1], { 0: 1 })).toBe(false);
    expect(sameValue({ a: undefined }, {})).toBe(true);
    expect(sameValue(null, {})).toBe(false);
  });
});

describe('updatePrompts', () => {
  const withPrompt = (text: string): AccountPreferences => ({
    ...DEFAULT_SHARED_SETTINGS,
    promptOverrides: { p1: { text } as never },
  });

  it('settles on what the server committed', async () => {
    setPreferences.mockResolvedValueOnce({ preferences: withPrompt('hi') });
    await usePreferencesStore.getState().updatePrompts({ p1: { text: 'hi' } as never });
    expect(setPreferences).toHaveBeenCalledWith({ promptOverrides: { p1: { text: 'hi' } } });
    expect(requirePreferences().promptOverrides['p1']).toEqual({
      text: 'hi',
    });
  });

  it('says it when a save, or a delete, did not take', async () => {
    setPreferences.mockResolvedValueOnce({ preferences: withPrompt('other') });
    await expect(
      usePreferencesStore.getState().updatePrompts({ p1: { text: 'hi' } as never }),
    ).rejects.toThrow('did not save p1');
    setPreferences.mockResolvedValueOnce({ preferences: withPrompt('hi') });
    await expect(usePreferencesStore.getState().updatePrompts({ p1: null })).rejects.toThrow(
      'did not save p1',
    );
  });
});

describe('shared state', () => {
  it('shows the agreed names for the stored API-key labels, leaving ids alone', () => {
    usePreferencesStore.getState().apply({
      ...shared(1, 'x'),
      secrets: {
        claude: [{ id: 'a', label: 'Claude API (paid)' }],
        codex: [{ id: 'b', label: 'OpenAI API (paid)' }],
      },
    } as never);
    const secrets = usePreferencesStore.getState().shared?.secrets as never as Record<
      string,
      { id: string; label: string }[]
    >;
    expect(secrets['claude']?.[0]).toEqual({ id: 'a', label: 'Anthropic API key' });
    expect(secrets['codex']?.[0]).toEqual({ id: 'b', label: 'OpenAI API key' });
  });

  it('knows nothing about connected providers until it has loaded', () => {
    expect(providerConnectedForModel(null)).toBeNull();
    expect(anyProviderConnected(null)).toBeNull();
  });

  it('reads connected accounts from the shared secrets', () => {
    const none = { secrets: { claude: [], codex: [], providerKeys: [] } } as never;
    const some = {
      secrets: { claude: [{ id: 'a', label: 'x', connected: true }], codex: [], providerKeys: [] },
    } as never;
    expect(anyProviderConnected(some)).toBe(true);
    expect(anyProviderConnected(none)).toBe(false);
    expect(providerConnectedForModel(none, 'claude-opus-5')).toBe(false);
    expect(providerConnectedForModel(some, 'claude-opus-5')).toBe(true);
  });
});

describe('acceptOffer', () => {
  it("turns the offered feature on with this surface's own write", async () => {
    setPreferences.mockResolvedValueOnce({
      preferences: { ...DEFAULT_SHARED_SETTINGS, agentsCanCall: true },
    });
    await acceptOffer('agentCalls');
    expect(setPreferences).toHaveBeenCalledWith({ agentsCanCall: true });
    expect(requirePreferences().agentsCanCall).toBe(true);
  });

  it('refuses an offer this build does not know, and writes nothing', async () => {
    await expect(acceptOffer('somethingNewer')).rejects.toThrow('turn it on in Settings');
    expect(setPreferences).not.toHaveBeenCalled();
  });
});
