// Settings → Goals (spec/14 § `/settings` details — Goals): the judge model, the
// default judge for new goals, and the judge's prompts as link rows into Settings → Prompts. Account-wide shared settings.

import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SETTINGS_PAGES, settingsPage } from '@patch/wire/settings';
import { renderRN, findHost, byTestId, textOf, actAsync, flush } from './testUtils/render';
import { api } from '../src/api/rest';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import {
  reportHost,
  resetHosts,
  seedSettings,
  settingsFixture,
} from './testUtils/settingsFixtures';
import { mockClientApi } from './testUtils/mockClientApi';
import { SettingsPageView } from '../src/components/settings/PageView';

const send = vi.fn();
vi.mock('../src/api/ws', () => ({ getWs: () => ({ send }) }));
mockClientApi({ settings: vi.fn(), setPreferences: vi.fn(), models: vi.fn() });

const CATALOGUE = [
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { id: 'claude-opus-5', label: 'Opus 5' },
];

type R = ReturnType<typeof renderRN>;
const mounted: R[] = [];
function mount(el: React.ReactElement): R {
  const r = renderRN(el);
  mounted.push(r);
  return r;
}
const get = (r: R, id: string): ReturnType<typeof findHost> => findHost(r.root, byTestId(id));

beforeEach(() => {
  send.mockReset();
  __resetRouterMock();
  vi.mocked(api.settings).mockReset().mockResolvedValue(settingsFixture());
  vi.mocked(api.setPreferences)
    .mockReset()
    .mockImplementation(async (patch) => ({
      preferences: { ...settingsFixture().preferences, ...patch },
    }));
  vi.mocked(api.models).mockReset().mockResolvedValue({ models: CATALOGUE });
  resetHosts();
  reportHost('home', { hostName: 'laptop', runsManager: true });
  seedSettings();
});

afterEach(() => {
  for (const r of mounted.splice(0)) {
    try {
      act(() => r.unmount());
    } catch {
      // already unmounted by the test
    }
  }
});

describe('Settings → Goals', () => {
  it('is a page of its own in Agents, after Chats', () => {
    const ids = SETTINGS_PAGES.map((p) => p.id);
    expect(ids.indexOf('goals')).toBe(ids.indexOf('chats') + 1);
    expect(settingsPage('goals')?.group).toBe('Agents');
    expect(settingsPage('goals')?.title).toBe('Goals');
  });

  it('shows Sonnet 5.5 as the judge model by default, and writes a pick', async () => {
    const r = mount(<SettingsPageView pageId="goals" />);
    await flush();
    expect(textOf(get(r, 'goal-model'))).toBe('Sonnet 5.5');
    await actAsync(() => get(r, 'goal-model').props.onPress());
    await actAsync(async () => {
      get(r, 'goal-model-option-claude-opus-5').props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ goalModel: 'claude-opus-5' });
  });

  it('shows the default judge and writes the level tapped', async () => {
    const r = mount(<SettingsPageView pageId="goals" />);
    expect(get(r, 'goal-stringency-2').props.accessibilityState).toMatchObject({ selected: true });
    await actAsync(async () => {
      get(r, 'goal-stringency-3').props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ goalStringency: 3 });
  });

  it('links the judge instructions and the extra guidance into Prompts', async () => {
    const r = mount(<SettingsPageView pageId="goals" />);
    expect(textOf(get(r, 'prompt-goal.judge.guidance-shown'))).toBe('None');
    expect(textOf(get(r, 'prompt-goal.judge.core-state'))).toBe('Default');
    await actAsync(() => get(r, 'prompt-goal.judge.guidance-open').props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/settings/[page]',
      params: { page: 'prompts', prompt: 'goal.judge.guidance' },
    });
  });

  it('shows the first line of guidance that has been edited', async () => {
    seedSettings({
      preferences: {
        ...settingsFixture().preferences,
        promptOverrides: {
          'goal.judge.guidance': { text: 'Judge harshly.\nAlways.', baseHash: 'x', editedAt: 1 },
        },
      },
    });
    const r = mount(<SettingsPageView pageId="goals" />);
    expect(textOf(get(r, 'prompt-goal.judge.guidance-shown'))).toBe('Judge harshly.\nAlways.');
    expect(textOf(get(r, 'prompt-goal.judge.guidance-state'))).toBe('Edited');
  });
});
