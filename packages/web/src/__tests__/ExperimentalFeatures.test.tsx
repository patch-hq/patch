// Settings → Experimental features: one switch per feature, all off by default,
// each hiding its own feature until switched on and writing the account-wide setting.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import { DEFAULT_SHARED_SETTINGS, EXPERIMENTAL_FEATURES } from '@patch/wire';
import { usePreferencesStore, DEFAULT_PREFERENCES } from '../stores/preferencesStore.js';
import { visibleSettingsPages } from '../routes/settings/pages.js';
import { actionVisible, visibleShortcuts } from '../lib/shortcuts.js';
import { resetSettingsState, makeFetch, renderSettings, json } from './settingsHarness.js';

describe('Experimental features — settings', () => {
  beforeEach(() => {
    resetSettingsState();
    usePreferencesStore.setState({ preferences: DEFAULT_PREFERENCES });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('every feature is off by default', () => {
    for (const f of EXPERIMENTAL_FEATURES) expect(DEFAULT_SHARED_SETTINGS[f.key]).toBe(false);
  });

  const none = DEFAULT_PREFERENCES;
  const ids = (prefs: typeof none): string[] => visibleSettingsPages(prefs).map((p) => p.id);

  it('shows each feature page only when that feature is on', () => {
    expect(ids(none)).toContain('experimental');
    for (const [page, key] of [
      ['manager', 'experimentalManager'],
      ['voice', 'experimentalCalls'],
      ['hooks', 'experimentalHooks'],
      ['meetings', 'experimentalMeetings'],
      ['computer', 'experimentalComputerUse'],
    ] as const) {
      expect(ids(none)).not.toContain(page);
      expect(ids({ ...none, [key]: true })).toContain(page);
    }
  });

  it('shortcut rows for a feature show only while its switch is on', () => {
    const actions = (prefs: typeof none): string[] =>
      visibleShortcuts(prefs).flatMap((r) => r.ids ?? []);
    for (const [id, key] of [
      ['jumpManager', 'experimentalManager'],
      ['fileBrowser', 'experimentalFiles'],
      ['toggleEditor', 'experimentalEditor'],
      ['toggleTerminal', 'experimentalTerminal'],
    ] as const) {
      expect(actions(none)).not.toContain(id);
      expect(actionVisible(id, none)).toBe(false);
      expect(actions({ ...none, [key]: true })).toContain(id);
      expect(actionVisible(id, { ...none, [key]: true })).toBe(true);
    }
    expect(actionVisible('newChat', none)).toBe(true);
  });

  it('one feature switch does not turn on another', () => {
    expect(ids({ ...none, experimentalManager: true })).not.toContain('voice');
    expect(ids({ ...none, experimentalCalls: true })).not.toContain('manager');
  });

  it('has a switch per feature, and each writes only its own setting', async () => {
    const patches: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      makeFetch({}, (u, init) => {
        if (u.includes('/api/settings') && init?.method === 'PATCH') {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          patches.push(body);
          return json({ preferences: { ...DEFAULT_PREFERENCES, ...body } });
        }
        return null;
      }),
    );
    renderSettings('/settings/experimental');
    for (const f of EXPERIMENTAL_FEATURES) {
      await screen.findByTestId(`experimental-${f.key.slice('experimental'.length).toLowerCase()}`);
    }
    fireEvent.click(screen.getByTestId('experimental-terminal'));
    await waitFor(() => expect(patches).toEqual([{ experimentalTerminal: true }]));
    expect(usePreferencesStore.getState().preferences.experimentalTerminal).toBe(true);
    expect(usePreferencesStore.getState().preferences.experimentalFiles).toBe(false);
  });

  it('Inbox is off by default and has its own toggle that writes experimentalInbox', async () => {
    expect(DEFAULT_SHARED_SETTINGS.experimentalInbox).toBe(false);
    const patches: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      makeFetch({}, (u, init) => {
        if (u.includes('/api/settings') && init?.method === 'PATCH') {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          patches.push(body);
          return json({ preferences: { ...DEFAULT_PREFERENCES, ...body } });
        }
        return null;
      }),
    );
    renderSettings('/settings/experimental');
    fireEvent.click(await screen.findByTestId('experimental-inbox'));
    await waitFor(() => expect(patches).toEqual([{ experimentalInbox: true }]));
    expect(usePreferencesStore.getState().preferences.experimentalTerminal).toBe(false);
  });
  it('Triage is off by default and has its own toggle that writes experimentalTriage', async () => {
    expect(DEFAULT_SHARED_SETTINGS.experimentalTriage).toBe(false);
    const patches: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      makeFetch({}, (u, init) => {
        if (u.includes('/api/settings') && init?.method === 'PATCH') {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          patches.push(body);
          return json({ preferences: { ...DEFAULT_PREFERENCES, ...body } });
        }
        return null;
      }),
    );
    renderSettings('/settings/experimental');
    fireEvent.click(await screen.findByTestId('experimental-triage'));
    await waitFor(() => expect(patches).toEqual([{ experimentalTriage: true }]));
    expect(usePreferencesStore.getState().preferences.experimentalTerminal).toBe(false);
  });
});
