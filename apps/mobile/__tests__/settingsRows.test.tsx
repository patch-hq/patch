// The generic Settings rows and the page view that draws a page from the definition
// (@patch/wire/settings): one row per kind, the commit rule for number, text and time, and the
// frame (title, intro, sections).

import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { settingsPage } from '@patch/wire/settings';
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
import {
  reportHost,
  resetHosts,
  seedSettings,
  settingsFixture,
} from './testUtils/settingsFixtures';
import { mockClientApi } from './testUtils/mockClientApi';
import { SettingsPageView } from '../src/components/settings/PageView';
import { useUiStore } from '../src/stores/uiStore';

vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: vi.fn() }) }));
mockClientApi({ settings: vi.fn(), setPreferences: vi.fn(), models: vi.fn() });

type R = ReturnType<typeof renderRN>;
const mounted: R[] = [];
async function open(pageId: string): Promise<R> {
  const r = renderRN(<SettingsPageView pageId={pageId} />);
  mounted.push(r);
  await flush();
  return r;
}
const get = (r: R, id: string): ReturnType<typeof findHost> => findHost(r.root, byTestId(id));
const saved = (): ReturnType<typeof vi.fn> => vi.mocked(api.setPreferences) as never;

beforeEach(() => {
  __resetRouterMock();
  vi.mocked(api.settings).mockReset().mockResolvedValue(settingsFixture());
  vi.mocked(api.setPreferences)
    .mockReset()
    .mockImplementation(async (patch) => ({
      preferences: { ...settingsFixture().preferences, ...patch },
    }));
  vi.mocked(api.models)
    .mockReset()
    .mockResolvedValue({ models: [{ id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }] });
  resetHosts();
  reportHost('home', { hostName: 'laptop', runsManager: true });
  seedSettings();
  useUiStore.setState({ errors: [] } as never);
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

describe('the page view', () => {
  it('draws the title and intro from the definition, and a card per section', async () => {
    const r = await open('agent');
    const page = settingsPage('agent')!;
    expect(textOf(get(r, 'settings-page-title'))).toBe(page.title);
    expect(textOf(get(r, 'settings-intro'))).toBe(page.intro);
    expect(get(r, 'settings-agent-0')).toBeTruthy();
    expect(get(r, 'question-expiry-seconds')).toBeTruthy();
  });

  it('marks a page behind an experimental switch', async () => {
    const r = await open('manager');
    expect(get(r, 'settings-experimental-tag')).toBeTruthy();
  });
});

describe('toggle and choice rows', () => {
  it('commit as soon as they change', async () => {
    const r = await open('agent');
    await actAsync(() => get(r, 'agents-control-chats-toggle').props.onValueChange(true));
    expect(saved()).toHaveBeenCalledWith({ agentsControlChats: true });
    await actAsync(() => get(r, 'provider-context-verbosity-full').props.onPress());
    expect(saved()).toHaveBeenCalledWith({ providerContextVerbosity: 'full' });
  });
});

describe('number rows', () => {
  it('commit on leaving the field, never per keystroke', async () => {
    const r = await open('agent');
    await actAsync(() => get(r, 'question-expiry-seconds').props.onChangeText('90'));
    expect(saved()).not.toHaveBeenCalled();
    await actAsync(() => get(r, 'question-expiry-seconds').props.onBlur());
    expect(saved()).toHaveBeenCalledWith({ questionExpirySeconds: 90 });
  });

  it('commit on Enter', async () => {
    const r = await open('agent');
    await actAsync(() => get(r, 'question-expiry-seconds').props.onChangeText('120'));
    await actAsync(() => get(r, 'question-expiry-seconds').props.onSubmitEditing());
    expect(saved()).toHaveBeenCalledWith({ questionExpirySeconds: 120 });
  });

  it('refuse an invalid value inline, send nothing and show the saved one again', async () => {
    const r = await open('agent');
    const before = get(r, 'question-expiry-seconds').props.value;
    await actAsync(() => get(r, 'question-expiry-seconds').props.onChangeText('0'));
    await actAsync(() => get(r, 'question-expiry-seconds').props.onBlur());
    expect(saved()).not.toHaveBeenCalled();
    expect(textOf(get(r, 'question-expiry-seconds-error'))).toContain('Expire after must be');
    expect(get(r, 'question-expiry-seconds').props.value).toBe(before);
    await actAsync(() => get(r, 'question-expiry-seconds').props.onChangeText('5'));
    expect(queryHost(r.root, byTestId('question-expiry-seconds-error'))).toBeNull();
  });

  it('go back to the saved value when the server refuses', async () => {
    const r = await open('agent');
    const before = get(r, 'question-expiry-seconds').props.value;
    vi.mocked(api.setPreferences).mockRejectedValueOnce(new Error('nope'));
    await actAsync(() => get(r, 'question-expiry-seconds').props.onChangeText('90'));
    await actAsync(() => get(r, 'question-expiry-seconds').props.onBlur());
    await flush();
    expect(get(r, 'question-expiry-seconds').props.value).toBe(before);
    expect(useUiStore.getState().errors.length).toBeGreaterThan(0);
  });

  it('turn a value with an off setting on and off with its switch', async () => {
    const r = await open('chats');
    await actAsync(() => get(r, 'cleanup-period-days-on').props.onValueChange(false));
    expect(saved()).toHaveBeenCalledWith({ cleanupPeriodDays: 0 });
  });
});

describe('text, time, model and prompt rows', () => {
  it('commit a time on blur and refuse one that is not a time', async () => {
    const r = await open('manager');
    await actAsync(() => get(r, 'rotation-time').props.onChangeText('07:30'));
    await actAsync(() => get(r, 'rotation-time').props.onBlur());
    expect(saved()).toHaveBeenCalledWith({ rotationTime: '07:30' });
    saved().mockClear();
    await actAsync(() => get(r, 'rotation-time').props.onChangeText('7pm'));
    await actAsync(() => get(r, 'rotation-time').props.onBlur());
    expect(saved()).not.toHaveBeenCalled();
    expect(get(r, 'rotation-time-error')).toBeTruthy();
  });

  it('show a model by its name', async () => {
    const r = await open('goals');
    expect(textOf(get(r, 'goal-model'))).toBe('Sonnet 5.5');
  });

  it('show a prompt with its state, clamped to two lines, and open the Prompts page on it', async () => {
    const r = await open('goals');
    expect(textOf(get(r, 'prompt-goal.judge.guidance-state'))).toBe('Default');
    expect(get(r, 'prompt-goal.judge.guidance-shown').props.numberOfLines).toBe(2);
    await actAsync(() => get(r, 'prompt-goal.judge.guidance-open').props.onPress());
    expect(routerMock.push).toHaveBeenCalled();
  });
});
