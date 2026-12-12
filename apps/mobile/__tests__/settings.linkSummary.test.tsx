// Settings → Agent → Link summary (spec/14 § Message links): the prompt the
// Summarise button runs with, a link row into Settings → Prompts. Account-wide
// shared setting.

import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PROMPT_CATALOGUE } from '@patch/wire';
import { AgentPage } from '../src/components/settings/AgentBehaviorSection';
import { renderRN, findHost, byTestId, textOf, actAsync, flush } from './testUtils/render';
import { api } from '../src/api/rest';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { useSettingsStore } from '../src/stores/settingsStore';
import {
  reportHost,
  resetHosts,
  seedSettings,
  settingsFixture,
} from './testUtils/settingsFixtures';

const send = vi.fn();
vi.mock('../src/api/ws', () => ({ getWs: () => ({ send }) }));
vi.mock('../src/api/rest', () => ({
  api: { settings: vi.fn(), setPreferences: vi.fn(), models: vi.fn() },
}));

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
  useSettingsStore.getState()._reset();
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

const ID = 'oneshot.link-summary.instruction';

describe('Settings → Agent → Link summary', () => {
  it('says whether the prompt is edited, and opens it in Prompts', async () => {
    const r = mount(<AgentPage />);
    await flush();
    expect(textOf(get(r, `prompt-${ID}-state`))).toBe('Default');
    expect(textOf(get(r, `prompt-${ID}-shown`))).toBe(
      PROMPT_CATALOGUE.get(ID).default.split('\n')[0],
    );
    await actAsync(() => get(r, `prompt-${ID}-open`).props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/settings/[page]',
      params: { page: 'prompts', prompt: ID },
    });
  });

  it('shows the first line of a prompt that has been edited', async () => {
    seedSettings({
      preferences: {
        ...settingsFixture().preferences,
        promptOverrides: { [ID]: { text: 'One line only.\nAlways.', baseHash: 'x', editedAt: 1 } },
      },
    });
    const r = mount(<AgentPage />);
    await flush();
    expect(textOf(get(r, `prompt-${ID}-state`))).toBe('Edited');
    expect(textOf(get(r, `prompt-${ID}-shown`))).toBe('One line only.');
  });
});
