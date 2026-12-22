import { usePreferencesStore } from '@patch/client';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import React from 'react';
import { Text } from 'react-native';
import { describe, expect, it, vi } from 'vitest';
import { SettingsGate, gatedScreen } from '../src/components/SettingsGate';
import { actSync, byTestId, findHost, queryHost, renderRN, textOf } from './testUtils/render';

const child = <Text testID="child">app</Text>;

describe('SettingsGate', () => {
  it('holds a screen back until there are settings, saying why when the load failed', () => {
    usePreferencesStore.getState().forget();
    const load = vi.fn(async () => undefined);
    usePreferencesStore.setState({ load });
    const r = renderRN(<SettingsGate>{child}</SettingsGate>);
    expect(queryHost(r.root, byTestId('child'))).toBeNull();
    actSync(() => usePreferencesStore.setState({ error: 'no answer from the server after 10s' }));
    expect(textOf(findHost(r.root, byTestId('settings-gate-error')))).toContain('no answer');
  });

  it('lets a screen through on settings kept from the last start, even when the refresh failed', () => {
    usePreferencesStore.setState({ preferences: DEFAULT_SHARED_SETTINGS, error: 'offline' });
    const r = renderRN(<SettingsGate>{child}</SettingsGate>);
    expect(queryHost(r.root, byTestId('child'))).not.toBeNull();
  });

  it('draws nothing over the screens while there are none, when quiet', () => {
    usePreferencesStore.getState().forget();
    const r = renderRN(<SettingsGate quiet>{child}</SettingsGate>);
    expect(queryHost(r.root, byTestId('child'))).toBeNull();
    expect(queryHost(r.root, byTestId('settings-gate'))).toBeNull();
  });

  it('leaves pairing out of the gate, since a device without an account has none', () => {
    usePreferencesStore.getState().forget();
    const pair = renderRN(gatedScreen({ route: { name: 'pair' }, children: child }));
    expect(queryHost(pair.root, byTestId('child'))).not.toBeNull();
  });
});
