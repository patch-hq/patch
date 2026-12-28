// spec/04 § Goals — the goal on the chat's status strip and the sheet it opens.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useChatStore, usePresenceStore } from '@patch/client';
import {
  renderRN,
  findHost,
  queryHost,
  byTestId,
  hasText,
  actSync,
  textOf,
} from './testUtils/render';
import { useUiStore } from '../src/stores/uiStore';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { toastText } from './helpers/errorTitle';
import { goalSetFixture, goalView } from './testUtils/goalSet';
import { seedSettings } from './testUtils/settingsFixtures';
import { GoalEditorSheet } from '../src/components/goal/GoalEditorSheet';
import { ChatStatus } from '../src/components/chat/status/ChatStatus';
import { GoalStripButton } from '../src/components/goal/GoalStripButton';
import { mockClientApi } from './testUtils/mockClientApi';

vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: vi.fn(), safeSend: vi.fn() }) }));
const apiMocks = vi.hoisted(() => ({ setGoal: vi.fn(async () => undefined) }));
vi.mock('../src/api/rest', () => ({ api: apiMocks }));

function Harness(): React.ReactElement {
  const row = useChatStore((s) => s.chats['c1']);
  return (
    <>
      {row ? <GoalStripButton row={row} /> : null}
      <GoalEditorSheet />
    </>
  );
}

function seed(extra: Record<string, unknown> = {}): void {
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      name: 'Chat',
      hostId: 'd1',
      folder: '/home/tom/p',
      chatStatus: { state: 'idle', since: 0 },
      permissionMode: 'auto',
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
      ...extra,
    },
  ]);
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
        { id: 'i2', text: 'Tests pass', mark: 'open', note: 'One still fails' },
      ],
    }),
    goalView({ id: 'c', title: 'Third' }),
  ],
  current: 1,
  lastCheck: { at: 1, result: 'not_complete', message: 'Tests still fail' },
});

beforeEach(() => {
  vi.clearAllMocks();
  __resetRouterMock();
  mockClientApi({});
  useChatStore.getState()._reset();
  useUiStore.setState({ errors: [] });
  usePresenceStore.setState({ hosts: {} });
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.setState({ hostOnline: true, hostsSeeded: true });
});

const press = (r: ReturnType<typeof renderRN>, id: string): void =>
  actSync(() => findHost(r.root, byTestId(id)).props.onPress());

describe('the goal on the status strip', () => {
  it('is absent without a goal', () => {
    seed();
    expect(queryHost(renderRN(<Harness />).root, byTestId('goal-chip'))).toBeNull();
  });

  it('shows where a set is, and no state chip while the goal is simply being worked on', () => {
    seed({ goalSet: SEQUENCE });
    const r = renderRN(<Harness />);
    expect(hasText(findHost(r.root, byTestId('goal-chip')), '2/3')).toBe(true);
    expect(queryHost(r.root, byTestId('goal-state'))).toBeNull();
  });

  it('a single goal shows no position', () => {
    seed({ goalSet: goalSetFixture() });
    const r = renderRN(<Harness />);
    expect(hasText(findHost(r.root, byTestId('goal-chip')), '1/1')).toBe(false);
  });

  it.each([
    [{ phase: 'waiting' }, {}, 'Waiting'],
    [{ phase: 'check_failed' }, {}, 'Check failed'],
    [{ phase: 'complete' }, {}, 'Complete'],
    [{ phase: 'working' }, { chatStatus: { state: 'waiting_for_user', since: 0 } }, 'Needs you'],
  ])('says %j on the chip and to a screen reader', (set, rowExtra, label) => {
    seed({ goalSet: goalSetFixture(set), ...rowExtra });
    const r = renderRN(<Harness />);
    expect(findHost(r.root, byTestId('goal-chip')).props.accessibilityLabel).toContain(label);
    expect(hasText(findHost(r.root, byTestId('goal-state')), label)).toBe(true);
  });
});

describe('a chat with nothing but a goal', () => {
  const status = {
    aware: [],
    running: [],
    about: [],
    artifacts: [],
    backgroundCount: 0,
    openArtifact: () => {},
  };
  const strip = () =>
    queryHost(renderRN(<ChatStatus chatId="c1" status={status} />).root, byTestId('status-strip'));

  it('has the strip for it, and none without', () => {
    seed();
    expect(strip()).toBeNull();
    seed({ goalSet: SEQUENCE });
    expect(hasText(strip()!, '2/3')).toBe(true);
  });
});

describe('the goal sheet', () => {
  it('lists the goals in order, the current checklist with the judge’s note, and the last check', () => {
    seed({ goalSet: SEQUENCE });
    const r = renderRN(<Harness />);
    press(r, 'goal-chip');
    const text = textOf(findHost(r.root, byTestId('goal-sheet')));
    expect(text.indexOf('First')).toBeLessThan(text.indexOf('Second'));
    expect(text.indexOf('Second')).toBeLessThan(text.indexOf('Third'));
    expect(hasText(findHost(r.root, byTestId('goal-item-done')), 'Map renders')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('goal-item-open')), 'One still fails')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('goal-last-check')), 'Not complete')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('goal-last-check')), 'Tests still fail')).toBe(true);
  });

  it('Open goes to the judge chat', () => {
    seed({ goalSet: SEQUENCE });
    const r = renderRN(<Harness />);
    press(r, 'goal-chip');
    press(r, 'goal-judge-open');
    expect(routerMock.push).toHaveBeenCalledWith('/chats/j1');
  });

  it('Edit opens the editor on the chat’s goals', () => {
    seed({ goalSet: goalSetFixture() });
    seedSettings();
    const r = renderRN(<Harness />);
    press(r, 'goal-chip');
    press(r, 'goal-edit-link');
    expect(findHost(r.root, byTestId('goal-text')).props.value).toBe('Ship it');
    expect(textOf(findHost(r.root, byTestId('goal-confirm')))).toBe('Save');
  });

  it('Clear goal clears it; a refused clear puts it back and says so', async () => {
    const set = goalSetFixture();
    seed({ goalSet: set });
    apiMocks.setGoal.mockRejectedValueOnce(new Error('host offline'));
    const r = renderRN(<Harness />);
    press(r, 'goal-chip');
    press(r, 'goal-clear-btn');
    expect(useChatStore.getState().chats['c1']!.goalSet).toBeNull();
    await Promise.resolve();
    await Promise.resolve();
    expect(apiMocks.setGoal).toHaveBeenCalledWith('c1', null);
    expect(useChatStore.getState().chats['c1']!.goalSet).toEqual(set);
    expect(toastText(useUiStore.getState().errors.at(-1)!)).toBe('Clear goal failed: host offline');
  });
});
