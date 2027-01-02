// spec/15 § Goal — the goal button on the chat's status strip and the sheet it opens.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ReactTestInstance } from 'react-test-renderer';
import { useChatStore, useGoalDraftStore, usePresenceStore } from '@patch/client';
import type { GoalSetView } from '@patch/wire';
import '../src/stores/pendingRows';
import {
  actAsync,
  actSync,
  byTestId,
  findAllHost,
  findHost,
  hasText,
  queryHost,
  renderRN,
  textOf,
} from './testUtils/render';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { goalSetFixture, goalView } from './testUtils/goalSet';
import { mockClientApi } from './testUtils/mockClientApi';
import { resetOutbox } from './testUtils/outbox';
import { GoalSheet } from '../src/components/goal/GoalSheet';
import { GoalStripButton } from '../src/components/goal/GoalStripButton';

vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: vi.fn(), safeSend: vi.fn() }) }));
const setGoal = vi.fn();

function Harness(): React.ReactElement {
  const row = useChatStore((s) => s.chats['c1']);
  return (
    <>
      {row ? <GoalStripButton row={row} /> : null}
      <GoalSheet />
    </>
  );
}

function open(goalSet: GoalSetView | null): ReturnType<typeof renderRN> {
  const r = button(goalSet);
  press(r, 'goal-chip');
  return r;
}
function button(goalSet: GoalSetView | null): ReturnType<typeof renderRN> {
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      name: 'Chat',
      hostId: 'd1',
      folder: '/home/p',
      chatStatus: { state: 'idle', since: 0 },
      permissionMode: 'auto',
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
      goalSet,
    },
  ]);
  return renderRN(<Harness />);
}

const SEQUENCE = goalSetFixture({
  goals: [
    goalView({ id: 'a', title: 'First', complete: true }),
    goalView({
      id: 'b',
      title: 'Second',
      judgeChatId: 'j1',
      items: [
        { id: 'i1', text: 'Map renders', mark: 'done', note: '' },
        { id: 'i2', text: 'Tests pass', mark: 'open', note: '' },
      ],
    }),
    goalView({ id: 'c', title: 'Third' }),
  ],
  current: 1,
  lastCheck: { at: 1, result: 'not_complete', message: 'Tests still fail' },
});

type Rendered = ReturnType<typeof renderRN>;
const press = (r: Rendered, id: string): void =>
  actSync(() => findHost(r.root, byTestId(id)).props.onPress());
const fields = (r: Rendered): ReactTestInstance[] => findAllHost(r.root, byTestId('goal-text'));
const texts = (r: Rendered): string[] => fields(r).map((f) => f.props.value as string);
const type = (r: Rendered, at: number, text: string): void =>
  actSync(() => fields(r)[at]!.props.onChangeText(text));
const close = (r: Rendered): Promise<void> =>
  actAsync(async () => {
    r.unmount();
    await new Promise((done) => setTimeout(done, 0));
  });
const sent = (): unknown[] => setGoal.mock.calls.map((c) => c[1]);

beforeEach(() => {
  setGoal.mockReset().mockResolvedValue(undefined);
  mockClientApi({ setGoal });
  __resetRouterMock();
  resetOutbox();
  useChatStore.getState()._reset();
  useGoalDraftStore.setState({ drafts: {} });
  usePresenceStore.setState({ connection: 'connected', hostOnline: true, hostsSeeded: true });
});

describe('the goal button', () => {
  it('is there with no goal, and says only Goal', () => {
    expect(textOf(findHost(button(null).root, byTestId('goal-chip')))).toBe('Goal');
  });

  it('shows the steps done, and no state while it is simply being worked on', () => {
    const r = button(SEQUENCE);
    expect(textOf(findHost(r.root, byTestId('goal-chip')))).toBe('1/3');
    expect(queryHost(r.root, byTestId('goal-state'))).toBeNull();
  });

  it('a single step has no count', () => {
    expect(textOf(findHost(button(goalSetFixture()).root, byTestId('goal-chip')))).toBe('Goal');
  });

  it.each([
    ['waiting', 'Waiting'],
    ['complete', 'Complete'],
  ] as const)('%s is on the button and told to a screen reader', (phase, label) => {
    const r = button(goalSetFixture({ phase }));
    expect(findHost(r.root, byTestId('goal-chip')).props.accessibilityLabel).toContain(label);
    expect(hasText(findHost(r.root, byTestId('goal-state')), label)).toBe(true);
  });
});

describe('the goal sheet', () => {
  it('lists every step with its sub-steps, and what the review wants under the step it is about', () => {
    const r = open(SEQUENCE);
    expect(texts(r)).toEqual(['First', 'Second', 'Map renders', 'Tests pass', 'Third']);
    expect(hasText(findHost(r.root, byTestId('goal-sheet')), '1 of 3 done')).toBe(true);
    const note = findHost(r.root, byTestId('goal-note'));
    expect(hasText(note, 'Changes needed:')).toBe(true);
    expect(hasText(note, 'Tests still fail')).toBe(true);
  });

  it('View review opens the review and closes the sheet', () => {
    const r = open(SEQUENCE);
    press(r, 'goal-judge-open');
    expect(routerMock.push).toHaveBeenCalledWith('/chats/j1');
    expect(queryHost(r.root, byTestId('goal-sheet'))).toBeNull();
  });

  it('return adds a step, the arrows nest it, and it is sent once, when the sheet closes', async () => {
    const r = open(null);
    expect(fields(r)[0]!.props.placeholder).toBe('What should get done?');
    expect(queryHost(r.root, byTestId('goal-keys'))).toBeNull();
    type(r, 0, 'Ship it\n');
    type(r, 1, 'Write the tests');
    actSync(() => fields(r)[1]!.props.onFocus());
    press(r, 'goal-indent');
    expect(setGoal).not.toHaveBeenCalled();
    await close(r);
    expect(sent()).toEqual([
      {
        goals: [
          expect.objectContaining({
            title: 'Ship it',
            items: [expect.objectContaining({ text: 'Write the tests' })],
          }),
        ],
      },
    ]);
  });

  it('delete on an empty line removes it', () => {
    const r = open(SEQUENCE);
    type(r, 4, '');
    actSync(() => fields(r)[4]!.props.onKeyPress({ nativeEvent: { key: 'Backspace' } }));
    expect(texts(r)).toEqual(['First', 'Second', 'Map renders', 'Tests pass']);
  });

  it('a mark ticks its step; closing with nothing changed sends nothing', async () => {
    const quiet = open(goalSetFixture());
    await close(quiet);
    expect(setGoal).not.toHaveBeenCalled();
    const r = open(goalSetFixture());
    press(r, 'goal-mark-working');
    await close(r);
    expect(sent()).toEqual([{ goals: [expect.objectContaining({ id: 'g1', done: true })] }]);
  });

  it('the bin clears the goal and closes', async () => {
    const r = open(goalSetFixture());
    await actAsync(() => findHost(r.root, byTestId('goal-clear-btn')).props.onPress());
    expect(queryHost(r.root, byTestId('goal-sheet'))).toBeNull();
    expect(useChatStore.getState().chats['c1']!.goalSet).toBeNull();
    expect(sent()).toEqual([null]);
  });
});
