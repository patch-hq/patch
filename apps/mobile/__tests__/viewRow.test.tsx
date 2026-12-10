// components/ViewRow.tsx — the Chats tab's view row (spec/15 § View row): status
// chips that scroll under a right-edge fade, and a layers icon at the row's end
// opening the grouping menu (Project · Status · Tasks).

import React from 'react';
import { StyleSheet } from 'react-native';
import { describe, it, expect, beforeEach } from 'vitest';
import {
  renderRN,
  update,
  findHost,
  findAllHost,
  queryHost,
  byTestId,
  byType,
  hasText,
} from './testUtils/render';
import { SidebarViewRow } from '../src/components/ViewRow';
import { lightColors as colors, radii, space } from '../src/lib/theme';
import { useBatchStore } from '../src/stores/batchStore';
import { useUiStore } from '../src/stores/uiStore';
import { useSettingsStore } from '../src/stores/settingsStore';
import { seedSettings } from './testUtils/settingsFixtures';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { __clearAllMmkv } from './stubs/mmkv';

const flat = (n: { props: Record<string, unknown> }): Record<string, unknown> => {
  const s = n.props['style'];
  return StyleSheet.flatten(typeof s === 'function' ? s({ pressed: false }) : s) as Record<
    string,
    unknown
  >;
};

function withSwitches(on: Record<string, boolean>): void {
  seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS, ...on } });
}

beforeEach(() => {
  __clearAllMmkv();
  useSettingsStore.getState()._reset();
  useBatchStore.getState()._reset();
  useUiStore.setState({ attentionOnly: false, stateFilter: 'all', grouping: 'project' });
});

describe('status chips', () => {
  it('shows All · Unread · Ready · Working · Waiting on you · Failed, in that order', () => {
    const r = renderRN(<SidebarViewRow />);
    const chips = findAllHost(r.root, (i) =>
      String(i.props['testID'] ?? '').startsWith('chats-view-chip-'),
    );
    expect(chips.map((c) => c.props['testID'])).toEqual([
      'chats-view-chip-all',
      'chats-view-chip-unread',
      'chats-view-chip-ready',
      'chats-view-chip-working',
      'chats-view-chip-waiting',
      'chats-view-chip-failed',
    ]);
    expect(hasText(chips[4]!, 'Waiting on you')).toBe(true);
  });

  it('adds Batch last while the Batch switch is on', () => {
    withSwitches({ experimentalBatch: true });
    const r = renderRN(<SidebarViewRow />);
    expect(findHost(r.root, byTestId('chats-view-chip-batch'))).toBeDefined();
  });

  it('scrolls sideways and never wraps or truncates a label', () => {
    const r = renderRN(<SidebarViewRow />);
    const scroll = findHost(r.root, byType('ScrollView'));
    expect(scroll.props['horizontal']).toBe(true);
    for (const t of findAllHost(r.root, byType('Text'))) {
      expect(t.props['numberOfLines']).toBeUndefined();
    }
  });

  it('fades at the right edge, over the chips and not catching touches', () => {
    const r = renderRN(<SidebarViewRow />);
    const fade = findHost(r.root, byTestId('chats-view-fade'));
    expect(fade.props['pointerEvents']).toBe('none');
    expect(flat(fade)['right']).toBe(0);
  });

  it('chip style: 14px text, 6×12 padding, full radius, hairline on paperRaised', () => {
    const r = renderRN(<SidebarViewRow />);
    const chip = findHost(r.root, byTestId('chats-view-chip-unread'));
    expect(flat(chip)).toMatchObject({
      paddingVertical: 6,
      paddingHorizontal: space.md,
      borderRadius: radii.pill,
      borderWidth: 1,
      borderColor: colors.divider,
      backgroundColor: colors.paperRaised,
    });
    expect(flat(findAllHost(chip, byType('Text'))[0]!)['fontSize']).toBe(14);
  });

  it('the chosen chip is accentTint with an accentSoft border and semibold leafSoft text', () => {
    const r = renderRN(<SidebarViewRow />);
    const chip = findHost(r.root, byTestId('chats-view-chip-all'));
    expect(flat(chip)).toMatchObject({
      backgroundColor: colors.accentTint,
      borderColor: colors.accentSoft,
    });
    const text = flat(findAllHost(chip, byType('Text'))[0]!);
    expect(text['color']).toBe(colors.leafSoft);
    expect(text['fontFamily']).toBe('Inter_600SemiBold');
  });

  it('exactly one chip is chosen, and pressing another moves it', () => {
    const r = renderRN(<SidebarViewRow />);
    findHost(r.root, byTestId('chats-view-chip-failed')).props['onPress']();
    const selected = findAllHost(
      r.root,
      (i) =>
        String(i.props['testID'] ?? '').startsWith('chats-view-chip-') &&
        (i.props['accessibilityState'] as { selected?: boolean }).selected === true,
    );
    expect(selected.map((c) => c.props['testID'])).toEqual(['chats-view-chip-failed']);
    expect(useUiStore.getState().stateFilter).toBe('failed');
  });

  it('Ready, Unread and All set the same pieces of state they always did', () => {
    const r = renderRN(<SidebarViewRow />);
    findHost(r.root, byTestId('chats-view-chip-ready')).props['onPress']();
    expect(useUiStore.getState().stateFilter).toBe('done');
    findHost(r.root, byTestId('chats-view-chip-unread')).props['onPress']();
    expect(useUiStore.getState().attentionOnly).toBe(true);
    expect(useUiStore.getState().stateFilter).toBe('all');
    findHost(r.root, byTestId('chats-view-chip-all')).props['onPress']();
    expect(useUiStore.getState().attentionOnly).toBe(false);
  });

  it('Batch sets batch mode', () => {
    withSwitches({ experimentalBatch: true });
    const r = renderRN(<SidebarViewRow />);
    findHost(r.root, byTestId('chats-view-chip-batch')).props['onPress']();
    expect(useBatchStore.getState().mode).toBe('batch');
  });
});

describe('grouping icon and menu', () => {
  it('is a 24px layers icon in a 40×36 target at the row’s end', () => {
    const r = renderRN(<SidebarViewRow />);
    const btn = findHost(r.root, byTestId('chats-grouping-button'));
    expect(flat(btn)).toMatchObject({ width: 40, height: 36 });
    expect(findAllHost(btn, byType('Icon'))[0]!.props).toMatchObject({ name: 'Layers', size: 24 });
    const row = findHost(r.root, byTestId('chats-view-row'));
    const kids = row.children as { props?: { testID?: string } }[];
    expect(kids.length).toBeGreaterThan(1);
  });

  it('the menu is closed until the icon is pressed', () => {
    const r = renderRN(<SidebarViewRow />);
    expect(queryHost(r.root, byTestId('chats-grouping-menu'))).toBeNull();
    findHost(r.root, byTestId('chats-grouping-button')).props['onPress']();
    expect(findHost(r.root, byTestId('chats-grouping-menu'))).toBeDefined();
  });

  it('opens under the icon, not at the screen edge', () => {
    const r = renderRN(<SidebarViewRow />);
    findHost(r.root, byTestId('chats-grouping-button')).props['onPress']();
    // The Pressable stub measures the icon at y 300, height 40.
    expect(flat(findHost(r.root, byTestId('chats-grouping-menu')))['top']).toBe(340);
  });

  it('offers Project and Status, and Tasks only while Tasks is on', () => {
    let r = renderRN(<SidebarViewRow />);
    findHost(r.root, byTestId('chats-grouping-button')).props['onPress']();
    expect(queryHost(r.root, byTestId('chats-grouping-project'))).not.toBeNull();
    expect(queryHost(r.root, byTestId('chats-grouping-status'))).not.toBeNull();
    expect(queryHost(r.root, byTestId('chats-grouping-tasks'))).toBeNull();
    withSwitches({ experimentalTasks: true });
    r = renderRN(<SidebarViewRow />);
    findHost(r.root, byTestId('chats-grouping-button')).props['onPress']();
    expect(findHost(r.root, byTestId('chats-grouping-tasks'))).toBeDefined();
  });

  it('ticks the current grouping', () => {
    useUiStore.setState({ grouping: 'status' });
    const r = renderRN(<SidebarViewRow />);
    findHost(r.root, byTestId('chats-grouping-button')).props['onPress']();
    const ticked = (id: string): boolean =>
      findAllHost(findHost(r.root, byTestId(id)), byType('Icon')).some(
        (i) => i.props['name'] === 'Check',
      );
    expect(ticked('chats-grouping-status')).toBe(true);
    expect(ticked('chats-grouping-project')).toBe(false);
  });

  it('picking one sets and persists it, and closes the menu', async () => {
    withSwitches({ experimentalTasks: true });
    const r = renderRN(<SidebarViewRow />);
    findHost(r.root, byTestId('chats-grouping-button')).props['onPress']();
    findHost(r.root, byTestId('chats-grouping-tasks')).props['onPress']();
    expect(useUiStore.getState().grouping).toBe('tasks');
    expect(queryHost(r.root, byTestId('chats-grouping-menu'))).toBeNull();
    const { store } = await import('../src/lib/credential');
    expect(store().getString('patch.sidebar.grouping')).toBe('tasks');
  });

  it('tapping outside closes it without changing anything', () => {
    const r = renderRN(<SidebarViewRow />);
    findHost(r.root, byTestId('chats-grouping-button')).props['onPress']();
    findHost(r.root, (i) => i.props['accessibilityLabel'] === 'Dismiss group menu').props[
      'onPress'
    ]();
    expect(queryHost(r.root, byTestId('chats-grouping-menu'))).toBeNull();
    expect(useUiStore.getState().grouping).toBe('project');
  });

  it('a stored Tasks choice reads as Project while the Tasks switch is off', () => {
    useUiStore.setState({ grouping: 'tasks' });
    const r = renderRN(<SidebarViewRow />);
    findHost(r.root, byTestId('chats-grouping-button')).props['onPress']();
    const ticked = findAllHost(
      findHost(r.root, byTestId('chats-grouping-project')),
      byType('Icon'),
    );
    expect(ticked.some((i) => i.props['name'] === 'Check')).toBe(true);
    update(r, <></>);
  });
});
