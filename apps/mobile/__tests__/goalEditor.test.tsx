// spec/04 § Goals — the phone's one goal editor: numbered goal cards, each with an
// optional checklist. Confirm sends the shared reducer's request.

import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderRN, findHost, findAllHost, queryHost, byTestId, textOf } from './testUtils/render';
import { api } from '../src/api/rest';
import { useChatStore } from '@patch/client';
import { seedSettings } from './testUtils/settingsFixtures';
import { goalSetFixture, goalView } from './testUtils/goalSet';
import { GoalEditorSheet, showGoalEditor } from '../src/components/goal/GoalEditorSheet';
import { mockClientApi } from './testUtils/mockClientApi';

mockClientApi({ setGoal: vi.fn().mockResolvedValue({}) });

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
  it('opens on one empty goal and cannot be confirmed empty', () => {
    const r = open();
    expect(findAllHost(r.root, byTestId('goal-card'))).toHaveLength(1);
    expect(textOf(findHost(r.root, byTestId('goal-confirm')))).toBe('Set goal');
    expect(findHost(r.root, byTestId('goal-confirm')).props.disabled).toBe(true);
  });

  it('Confirm sets the goal from the title typed, and closes', async () => {
    const r = open();
    type(r, 'goal-text', '  Ship it ');
    await act(async () => findHost(r.root, byTestId('goal-confirm')).props.onPress());
    expect(api.setGoal).toHaveBeenCalledWith('c1', {
      goals: [expect.objectContaining({ title: 'Ship it', items: [] })],
    });
    expect(queryHost(r.root, byTestId('goal-editor-sheet'))).toBeNull();
  });

  it('Add goal numbers the cards and Add item adds checklist items', async () => {
    const r = open({ chatId: 'c1', text: 'First' });
    press(r, 'goal-add');
    expect(findAllHost(r.root, byTestId('goal-card'))).toHaveLength(2);
    const second = findAllHost(r.root, byTestId('goal-card'))[1]!;
    act(() => findHost(second, byTestId('goal-text')).props.onChangeText('Release'));
    act(() => findHost(second, byTestId('goal-add-item')).props.onPress());
    act(() => findHost(second, byTestId('goal-item')).props.onChangeText('Tag it'));
    await act(async () => findHost(r.root, byTestId('goal-confirm')).props.onPress());
    expect(api.setGoal).toHaveBeenCalledWith('c1', {
      goals: [
        expect.objectContaining({ title: 'First' }),
        expect.objectContaining({
          title: 'Release',
          items: [expect.objectContaining({ text: 'Tag it' })],
        }),
      ],
    });
  });

  it('editing an open goal keeps its title and says Save', () => {
    useChatStore
      .getState()
      .patchRow('c1', { goalSet: goalSetFixture({ goals: [goalView({ title: 'Existing' })] }) });
    const r = open();
    expect(findHost(r.root, byTestId('goal-text')).props.value).toBe('Existing');
    expect(textOf(findHost(r.root, byTestId('goal-confirm')))).toBe('Save');
  });
});
