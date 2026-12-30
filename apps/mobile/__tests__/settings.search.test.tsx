// Settings search on the phone (spec/14 § `/settings` details → Search): results stand in for the
// page list, a result opens its page at `?setting=<id>`, and the page lands on that setting.

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactTestRenderer } from 'react-test-renderer';
import SettingsScreen from '../app/(tabs)/settings';
import { SettingAnchor, RevealContext } from '../src/components/settings/SettingAnchor';
import { JUMP_HIGHLIGHT_MS } from '../src/lib/chatJump';
import {
  actSync,
  byTestId,
  findAllHost,
  findHost,
  queryHost,
  renderRN,
  renderRNWithNodeMock,
  textOf,
} from './testUtils/render';
import { mockClientApi } from './testUtils/mockClientApi';
import { putSettings, settingsFixture } from './testUtils/settingsFixtures';
import { __resetRouterMock, __setLocalSearchParams, routerMock } from './stubs/expo-router';

mockClientApi({ settings: vi.fn(() => new Promise(() => {})), me: vi.fn(), version: vi.fn() });
vi.mock('../src/lib/updateCheck', () => ({
  getLastCheckedAt: vi.fn(() => null),
  runUpdateCheck: vi.fn(),
  fetchPublishedApk: vi.fn(async () => null),
}));

let mounted: ReactTestRenderer | null = null;
beforeEach(() => {
  __resetRouterMock();
  putSettings(settingsFixture());
});
afterEach(() => {
  actSync(() => mounted?.unmount());
  mounted = null;
  vi.useRealTimers();
});

const type = (r: ReactTestRenderer, text: string): void =>
  actSync(() => findHost(r.root, byTestId('settings-search')).props.onChangeText(text));

describe('Settings search', () => {
  it('replaces the page list with matches and opens one at its setting', () => {
    const r = (mounted = renderRN(<SettingsScreen />));
    type(r, 'send phone');
    expect(queryHost(r.root, byTestId('settings-row-agent'))).toBeNull();
    const hits = findAllHost(r.root, byTestId('settings-search-hit'));
    expect(textOf(hits[0]!)).toContain('Send to my phone after');
    expect(textOf(hits[0]!)).toContain('Notifications');
    actSync(() => hits[0]!.props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/settings/[page]',
      params: { page: 'notifications', setting: 'send-to-phone-after' },
    });
  });

  it('gives the page list back when cleared, and says when nothing matches', () => {
    const r = (mounted = renderRN(<SettingsScreen />));
    type(r, 'zebra');
    expect(textOf(findHost(r.root, byTestId('settings-search-none')))).toBe(
      'No setting matches “zebra”',
    );
    actSync(() => findHost(r.root, byTestId('settings-search-clear')).props.onPress());
    expect(queryHost(r.root, byTestId('settings-row-agent'))).not.toBeNull();
  });

  it('scrolls to the requested setting once and tints it for a moment', () => {
    vi.useFakeTimers();
    __setLocalSearchParams({ page: 'notifications', setting: 'send-to-phone-after' });
    const reveal = vi.fn();
    const node = {};
    const r = (mounted = renderRNWithNodeMock(
      <RevealContext.Provider value={reveal}>
        <SettingAnchor id="notifications-master">{null}</SettingAnchor>
        <SettingAnchor id="send-to-phone-after">{null}</SettingAnchor>
      </RevealContext.Provider>,
      () => node,
    ));
    const landed = findHost(r.root, byTestId('setting-landed-send-to-phone-after'));
    actSync(() => landed.props.onLayout());
    actSync(() => landed.props.onLayout());
    expect(reveal).toHaveBeenCalledTimes(1);
    expect(reveal).toHaveBeenCalledWith(expect.anything());
    expect(queryHost(r.root, byTestId('setting-landed-tint'))).not.toBeNull();
    actSync(() => vi.advanceTimersByTime(JUMP_HIGHLIGHT_MS));
    expect(queryHost(r.root, byTestId('setting-landed-tint'))).toBeNull();
  });
});
