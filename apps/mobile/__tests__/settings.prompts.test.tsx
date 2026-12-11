// Every prompt Patch sends lives once, on the page for the feature it drives,
// each Default or Custom, opening the shared full-screen editor.

import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DEFAULT_WATCH_CHECK_IN_PROMPT } from '@patch/wire';
import {
  AgentPage,
  LayerEditor,
  promptSummary,
  TEXT_PROMPTS,
} from '../src/components/settings/AgentBehaviorSection';
import { VoicePersonEditor } from '../src/components/settings/VoiceProfilesSection';
import { GoalsPage } from '../src/components/settings/GoalsSection';
import {
  ManagerPage,
  MeetingsPage,
  VoicePage,
} from '../src/components/settings/PreferenceSections';
import { SETTINGS_PAGES } from '../src/components/settings/pages';
import {
  renderRN,
  findHost,
  queryHost,
  byTestId,
  textOf,
  actAsync,
  flush,
} from './testUtils/render';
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
  api: {
    settings: vi.fn(),
    setPreferences: vi.fn(),
    models: vi.fn(),
    managerHome: vi.fn(async () => ({ hostId: null })),
    getChatSession: vi.fn(async () => ({ session: null })),
    managerFinished: vi.fn(async () => ({ waiting: 0, sending: 0, lastSent: null })),
    rotateChat: vi.fn(async () => ({ ok: true })),
    voiceUsage: vi.fn(async () => null),
    devices: vi.fn(async () => ({ devices: [] })),
  },
}));

type R = ReturnType<typeof renderRN>;
const mounted: R[] = [];
function mount(el: React.ReactElement): R {
  const r = renderRN(el);
  mounted.push(r);
  return r;
}
const get = (r: R, id: string): ReturnType<typeof findHost> => findHost(r.root, byTestId(id));
const queryTestId = (r: R, id: string): ReturnType<typeof queryHost> =>
  queryHost(r.root, byTestId(id));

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
  vi.mocked(api.models).mockReset().mockResolvedValue({ models: [] });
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

describe('Settings prompts', () => {
  it('has no Prompts page of its own any more', () => {
    expect(SETTINGS_PAGES.find((p) => p.id === 'prompts')).toBeUndefined();
  });

  it('every prompt sits on its own page previewed on one line, and opens its editor', async () => {
    const pages: Array<[React.ReactElement, string[]]> = [
      [<AgentPage key="a" />, ['question-expired', 'watch-check-in', 'job-autonomy']],
      [<ManagerPage key="m" />, ['manager', 'manager-voice']],
      [
        <VoicePage key="v" />,
        [
          'voice-instructions',
          'voice-relay-handoff-answer',
          'voice-relay-chat-reply',
          'voice-relay-unprompted',
          'voice-relay-failure',
          'voice-guest',
        ],
      ],
      [<MeetingsPage key="me" />, ['meeting-now', 'meeting-notes', 'meeting-actions']],
    ];
    for (const [el, layers] of pages) {
      const r = mount(el);
      await flush();
      // Voice calls folds its instructions away until the row is opened.
      if (queryTestId(r, 'voice-instructions-section') !== null) {
        await actAsync(() => get(r, 'voice-instructions-section').props.onPress());
      }
      for (const layer of layers) {
        expect(textOf(get(r, `prompt-${layer}-shown`))).toBe(
          promptSummary(TEXT_PROMPTS[layer as keyof typeof TEXT_PROMPTS].fallback),
        );
      }
    }
    const r = mount(<AgentPage />);
    await flush();
    await actAsync(() => get(r, 'prompt-watch-check-in-edit').props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/settings/layer',
      params: { layer: 'watch-check-in' },
    });
    // The goal judge keeps its own row on Goals.
    const g = mount(<GoalsPage />);
    await flush();
    expect(get(g, 'goal-judge-edit')).toBeTruthy();
  });

  it('writes the check-in interval, and ignores a value that is not a positive whole number', async () => {
    const r = mount(<AgentPage />);
    await flush();
    expect(get(r, 'watch-check-in-minutes').props.value).toBe('60');
    await actAsync(() => get(r, 'watch-check-in-minutes').props.onChangeText('0'));
    await actAsync(() => get(r, 'watch-check-in-minutes').props.onBlur());
    expect(api.setPreferences).not.toHaveBeenCalled();
    await actAsync(() => get(r, 'watch-check-in-minutes').props.onChangeText('15'));
    await actAsync(async () => {
      get(r, 'watch-check-in-minutes').props.onBlur();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ watchCheckInMinutes: 15 });
  });

  it('previews an edited prompt', async () => {
    seedSettings({
      preferences: { ...settingsFixture().preferences, watchCheckInPrompt: 'Mine.' },
    });
    const r = mount(<AgentPage />);
    await flush();
    expect(textOf(get(r, 'prompt-watch-check-in-shown'))).toBe('Mine.');
  });
});

describe('Settings → Meetings models and timing', () => {
  it('shows the default meeting models and writes the interval, with no transcription model field', async () => {
    const r = mount(<MeetingsPage />);
    await flush();
    expect(get(r, 'meeting-analysis-model')).toBeTruthy();
    expect(get(r, 'meeting-cleanup-model')).toBeTruthy();
    expect(get(r, 'meeting-research-model')).toBeTruthy();
    expect(get(r, 'meeting-analyse-seconds').props.value).toBe('45');
    expect(get(r, 'meeting-research-seconds').props.value).toBe(
      String(settingsFixture().preferences.meetingResearchSeconds),
    );

    expect(r.root.findAll((n) => n.props.testID === 'meeting-transcription-model')).toHaveLength(0);

    await actAsync(() => get(r, 'meeting-analyse-seconds').props.onChangeText('2'));
    await actAsync(() => get(r, 'meeting-analyse-seconds').props.onBlur());
    expect(api.setPreferences).not.toHaveBeenCalledWith({ meetingAnalyseSeconds: 2 });
    expect(get(r, 'meeting-analyse-seconds').props.value).toBe('45');

    await actAsync(() => get(r, 'meeting-analyse-seconds').props.onChangeText('30'));
    await actAsync(async () => {
      get(r, 'meeting-analyse-seconds').props.onBlur();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ meetingAnalyseSeconds: 30 });

    await actAsync(() => get(r, 'meeting-research-seconds').props.onChangeText('5'));
    await actAsync(() => get(r, 'meeting-research-seconds').props.onBlur());
    expect(api.setPreferences).not.toHaveBeenCalledWith({ meetingResearchSeconds: 5 });

    await actAsync(() => get(r, 'meeting-research-seconds').props.onChangeText('120'));
    await actAsync(async () => {
      get(r, 'meeting-research-seconds').props.onBlur();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ meetingResearchSeconds: 120 });
  });
});

describe('the check-in prompt editor', () => {
  it('starts from the default, saves an edit, and Reset writes the default back', async () => {
    const r = mount(<LayerEditor layer="watch-check-in" />);
    expect(get(r, 'layer-editor-text').props.value).toBe(DEFAULT_WATCH_CHECK_IN_PROMPT);
    expect(get(r, 'layer-editor-reset').props.disabled).toBe(true);
    await actAsync(() => get(r, 'layer-editor-text').props.onChangeText('Still alive?'));
    await actAsync(async () => {
      get(r, 'layer-editor-save').props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ watchCheckInPrompt: 'Still alive?' });

    seedSettings({
      preferences: { ...settingsFixture().preferences, watchCheckInPrompt: 'Mine.' },
    });
    const r2 = mount(<LayerEditor layer="watch-check-in" />);
    await actAsync(async () => {
      get(r2, 'layer-editor-reset').props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({
      watchCheckInPrompt: DEFAULT_WATCH_CHECK_IN_PROMPT,
    });
  });
});

describe("a recognised person's prompt", () => {
  const eleanor = {
    id: 'p1',
    name: 'Eleanor',
    access: 'household' as const,
    prompt: '',
    samples: 0,
  };
  const seedPeople = (prompt: string): void =>
    void seedSettings({
      preferences: {
        ...settingsFixture().preferences,
        voiceProfiles: [{ ...eleanor, prompt }],
      },
    });

  it('is opened from Who is speaking on Voice calls, and opens its editor', async () => {
    seedPeople('');
    const r = mount(<VoicePage />);
    await flush();
    await actAsync(() => get(r, 'voice-more-speakers').props.onPress());
    expect(textOf(get(r, 'voice-person-p1-state'))).toBe('No voice yet');
    await actAsync(() => get(r, 'voice-person-p1-edit').props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/settings/voice-person',
      params: { id: 'p1' },
    });
  });

  it('starts from the default for their name, saves an edit, and Reset blanks it', async () => {
    seedPeople('');
    const r = mount(<VoicePersonEditor id="p1" />);
    expect(get(r, 'voice-person-text').props.value).toBe('You are speaking with Eleanor.');
    expect(get(r, 'voice-person-reset').props.disabled).toBe(true);
    await actAsync(() => get(r, 'voice-person-text').props.onChangeText('Keep it simple.'));
    await actAsync(async () => {
      get(r, 'voice-person-save').props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({
      voiceProfiles: [{ ...eleanor, prompt: 'Keep it simple.' }],
    });

    seedPeople('Mine.');
    const r2 = mount(<VoicePersonEditor id="p1" />);
    await actAsync(async () => {
      get(r2, 'voice-person-reset').props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({
      voiceProfiles: [{ ...eleanor, prompt: '' }],
    });
  });
});
