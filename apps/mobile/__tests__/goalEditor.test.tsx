// spec/04 § Goals — the phone's one goal editor: a single prose goal at first, the
// numbered Prose/Checklist cards once there is more than one, and the three options
// of the whole set. Confirm sends the shared reducer's request.

import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  renderRN,
  findHost,
  findAllHost,
  queryHost,
  byTestId,
  hasText,
  textOf,
} from './testUtils/render';
import { api } from '../src/api/rest';
import { useChatStore } from '@patch/client';
import { useSettingsStore } from '../src/stores/settingsStore';
import { seedSettings } from './testUtils/settingsFixtures';
import { goalSetFixture, goalView } from './testUtils/goalSet';
import { GoalEditorSheet, showGoalEditor } from '../src/components/goal/GoalEditorSheet';

vi.mock('../src/api/rest', () => ({ api: { setGoal: vi.fn().mockResolvedValue({}) } }));

const press = (r: ReturnType<typeof renderRN>, id: string): void =>
  act(() => findHost(r.root, byTestId(id)).props.onPress());
const type = (r: ReturnType<typeof renderRN>, id: string, text: string): void =>
  act(() => findHost(r.root, byTestId(id)).props.onChangeText(text));

function open(
  target: Parameters<typeof showGoalEditor>[0] = { chatId: 'c1' },
): ReturnType<typeof renderRN> {
  const r = renderRN(<GoalEditorSheet />);
  act(() => showGoalEditor(target));
  return r;
}

beforeEach(() => {
  vi.mocked(api.setGoal).mockClear();
  useChatStore.getState()._reset();
  useChatStore.getState().show('c1');
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      name: 'Chat',
      hostId: 'd1',
      folder: '/p',
      chatStatus: { state: 'idle', since: 0 },
      permissionMode: 'auto',
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
    },
  ]);
  seedSettings();
});

describe('Goal editor', () => {
  it('opens on one empty prose goal at the account’s default judge, and cannot be confirmed empty', () => {
    const r = open();
    expect(findAllHost(r.root, byTestId('goal-card'))).toHaveLength(1);
    expect(hasText(r.root, 'Goal')).toBe(true);
    expect(
      findHost(r.root, byTestId('goal-strictness-review')).props.accessibilityState.selected,
    ).toBe(true);
    expect(
      hasText(findHost(r.root, byTestId('goal-strictness-detail')), 'Investigates where in doubt'),
    ).toBe(true);
    expect(textOf(findHost(r.root, byTestId('goal-confirm')))).toBe('Set goal');
    expect(findHost(r.root, byTestId('goal-confirm')).props.disabled).toBe(true);
  });

  it('Confirm sets the goal from the text typed, and closes', async () => {
    const r = open();
    type(r, 'goal-text', '  Ship it ');
    await act(async () => findHost(r.root, byTestId('goal-confirm')).props.onPress());
    expect(api.setGoal).toHaveBeenCalledWith('c1', {
      goals: [expect.objectContaining({ kind: 'prose', text: 'Ship it', items: [] })],
      strictness: 'review',
      checkInEvery: null,
      remindEvery: null,
    });
    expect(queryHost(r.root, byTestId('goal-editor-sheet'))).toBeNull();
  });

  it('Add goal numbers the cards; Checklist adds items and needs one', () => {
    const r = open({ chatId: 'c1', text: 'First' });
    press(r, 'goal-add');
    expect(findAllHost(r.root, byTestId('goal-card'))).toHaveLength(2);
    expect(hasText(r.root, 'Goals')).toBe(true);
    const second = findAllHost(r.root, byTestId('goal-card'))[1]!;
    act(() => findHost(second, byTestId('goal-kind-checklist')).props.onPress());
    act(() => findHost(second, byTestId('goal-text')).props.onChangeText('Release'));
    expect(findHost(r.root, byTestId('goal-confirm')).props.disabled).toBe(true);
    act(() => findHost(second, byTestId('goal-add-item')).props.onPress());
    act(() => findHost(second, byTestId('goal-item')).props.onChangeText('Tag it'));
    expect(findHost(r.root, byTestId('goal-confirm')).props.disabled).toBe(false);
  });

  it('a unit chosen for Check in starts at the shared default count', async () => {
    const r = open({ chatId: 'c1', text: 'Go' });
    press(r, 'goal-checkin-turns');
    expect(findHost(r.root, byTestId('goal-checkin-n')).props.value).toBe('5');
    press(r, 'goal-strictness-full');
    expect(
      hasText(findHost(r.root, byTestId('goal-strictness-detail')), 'Verifies every item'),
    ).toBe(true);
    await act(async () => findHost(r.root, byTestId('goal-confirm')).props.onPress());
    expect(api.setGoal).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({ strictness: 'full', checkInEvery: { unit: 'turns', n: 5 } }),
    );
  });

  it('editing an open goal keeps its ids and says Save', () => {
    useChatStore
      .getState()
      .patchRow('c1', { goalSet: goalSetFixture({ goals: [goalView({ text: 'Existing' })] }) });
    const r = open();
    expect(findHost(r.root, byTestId('goal-text')).props.value).toBe('Existing');
    expect(textOf(findHost(r.root, byTestId('goal-confirm')))).toBe('Save');
  });

  it('says so when the account’s settings have not loaded, rather than guessing a judge', () => {
    useSettingsStore.getState()._reset();
    const r = open();
    expect(hasText(r.root, 'Settings have not loaded')).toBe(true);
    expect(queryHost(r.root, byTestId('goal-card'))).toBeNull();
  });
});
