// The chat status (spec/15 § Chat detail → Status): the full-width lines, the slim icon line and
// the sheet, with each old bar's gating and actions now reached through them. Exercised through the
// real chat store, so a write is proven to land on the row the screen renders from.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { TodoItem } from '@patch/wire';
import {
  renderRN,
  findHost,
  findAllHost,
  queryHost,
  byTestId,
  hasText,
  textOf,
  actSync,
  actAsync,
} from './testUtils/render';
import { useChatStore, usePresenceStore } from '@patch/client';
import { useUiStore } from '../src/stores/uiStore';
import { useOutageStore } from '../src/stores/outageStore';
import { routerMock } from './stubs/expo-router';
import { openRow, openSheet, tapRow } from './testUtils/status';
import { toastText } from './helpers/errorTitle';
import { goalSetFixture, goalView } from './testUtils/goalSet';
import { seedSettings } from './testUtils/settingsFixtures';
import { GoalEditorSheet } from '../src/components/goal/GoalEditorSheet';

const wsSend = vi.hoisted(() => vi.fn());
vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: wsSend, safeSend: vi.fn() }) }));

const apiMocks = vi.hoisted(() => ({
  setGoal: vi.fn(async () => undefined),
  setReminder: vi.fn(async () => undefined),
  setTodos: vi.fn(async () => undefined),
  archiveChat: vi.fn(async () => undefined),
  hideChat: vi.fn(async (): Promise<unknown> => undefined),
  getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
  getJob: vi.fn(async () => ({ name: 'Nightly' })),
}));
vi.mock('../src/api/rest', () => ({ api: apiMocks }));

const { ChatStatus } = await import('../src/components/chat/status/ChatStatus');
const { useSettingsStore } = await import('../src/stores/settingsStore');

const review = vi.fn();

function Harness(): React.ReactElement {
  const row = useChatStore((s) => s.chats['c1']);
  return <ChatStatus chatId="c1" row={row} onReviewPending={review} />;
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

const TODOS: TodoItem[] = [
  { text: 'Read the spec', status: 'completed' },
  { text: 'Rebuild the index', status: 'in_progress' },
  { text: 'Ship it', status: 'pending' },
];

const flush = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

beforeEach(() => {
  vi.clearAllMocks();
  useChatStore.getState()._reset();
  useUiStore.setState({ errors: [] });
  usePresenceStore.setState({ hosts: {} });
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.setState({ hostOnline: true, hostsSeeded: true });
});

describe('ChatStatus — an ordinary chat', () => {
  it('renders no line, no sheet and nothing else when there is nothing to say', () => {
    seed();
    const r = renderRN(<Harness />);
    expect(queryHost(r.root, byTestId('status-strip'))).toBeNull();
    expect(findAllHost(r.root, (i) => i.props.testID?.startsWith('status-aware')).length).toBe(0);
    expect(queryHost(r.root, byTestId('status-sheet'))).toBeNull();
  });
});

describe('ChatStatus — tiers', () => {
  it('shows about-items as labelled chips in a fixed order, and lists them in the sheet', () => {
    seed({ goalSet: goalSetFixture(), todos: TODOS, reminder: 'Careful', status: 'archived' });
    const r = renderRN(<Harness />);
    const ids = findAllHost(r.root, (i) =>
      String(i.props.testID ?? '').startsWith('status-chip-'),
    ).map((i) => i.props.testID);
    expect(ids).toEqual([
      'status-chip-goal',
      'status-chip-tasks',
      'status-chip-reminder',
      'status-chip-archived',
    ]);
    expect(hasText(findHost(r.root, byTestId('status-chip-tasks')), '1/3')).toBe(true);
    expect(queryHost(r.root, byTestId('status-chip-agent'))).toBeNull();
    openSheet(r);
    expect(hasText(findHost(r.root, byTestId('status-sheet')), 'Reminder')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('status-sheet')), 'Running')).toBe(false);
  });

  it('a waiting permission is a full-width line whose action takes the user to the card', () => {
    seed({ chatStatus: { state: 'waiting_for_user', since: 0, waitingOn: 'permission' } });
    const r = renderRN(<Harness />);
    expect(hasText(findHost(r.root, byTestId('status-permission')), 'Needs your approval')).toBe(
      true,
    );
    actSync(() => findHost(r.root, byTestId('status-permission-action')).props.onPress());
    expect(review).toHaveBeenCalledTimes(1);
    expect(queryHost(r.root, byTestId('status-strip'))).toBeNull();
  });

  it('aware lines sit above the icon line, most urgent first', () => {
    seed({
      chatStatus: { state: 'waiting_for_user', since: 0, waitingOn: 'permission' },
      goalSet: goalSetFixture(),
    });
    usePresenceStore.getState().setConnection('offline');
    const r = renderRN(<Harness />);
    const order = findAllHost(
      r.root,
      (i) => i.props.testID === 'status-permission' || i.props.testID === 'status-strip',
    ).map((i) => i.props.testID);
    expect(order).toEqual(['status-permission', 'status-strip']);
  });
});

describe('Goal', () => {
  it('its chip carries the goal; the sheet opens on its checklist', () => {
    seed({
      goalSet: goalSetFixture({
        goals: [
          goalView({
            title: 'Get the bus tracker working',
            items: [
              { id: 'i1', text: 'Map renders', source: 'judge', mark: 'done', note: '' },
              { id: 'i2', text: 'Tests pass', source: 'judge', mark: 'open', note: '' },
            ],
          }),
        ],
        checks: 2,
      }),
    });
    const r = renderRN(<Harness />);
    expect(
      hasText(findHost(r.root, byTestId('status-chip-goal')), 'Get the bus tracker working'),
    ).toBe(true);
    openSheet(r);
    const row = findHost(r.root, byTestId('status-goal-open'));
    expect(hasText(row, 'Get the bus tracker working')).toBe(true);
    expect(hasText(row, 'Working')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('goal-item-done')), '✓ Map renders')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('goal-item-open')), '○ Tests pass')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('goal-detail')), '2 checks · Review')).toBe(true);
  });

  it('a set of several goals says which one it is on, and a needs-you item is flagged', () => {
    seed({
      goalSet: goalSetFixture({
        goals: [goalView({ id: 'a', text: 'First' }), goalView({ id: 'b', text: 'Second' })],
        current: 1,
        phase: 'needs_you',
      }),
    });
    const r = renderRN(<Harness />);
    openSheet(r);
    const row = findHost(r.root, byTestId('status-goal-open'));
    expect(hasText(row, 'Second')).toBe(true);
    expect(hasText(row, 'Needs you · 2 of 2')).toBe(true);
  });

  it('Edit goal opens the editor on the chat’s goals', () => {
    seed({ goalSet: goalSetFixture() });
    seedSettings();
    const r = renderRN(
      <>
        <Harness />
        <GoalEditorSheet />
      </>,
    );
    openRow(r, 'status-goal');
    actSync(() => findHost(r.root, byTestId('goal-edit-link')).props.onPress());
    expect(findHost(r.root, byTestId('goal-text')).props.value).toBe('Ship it');
    expect(textOf(findHost(r.root, byTestId('goal-confirm')))).toBe('Save');
    useSettingsStore.getState()._reset();
  });

  it('Clear goal clears it; a refused clear puts it back and says so', async () => {
    const set = goalSetFixture();
    seed({ goalSet: set });
    apiMocks.setGoal.mockRejectedValueOnce(new Error('host offline'));
    const r = renderRN(<Harness />);
    openRow(r, 'status-goal');
    actSync(() => findHost(r.root, byTestId('status-goal-clear')).props.onPress());
    expect(useChatStore.getState().chats['c1']!.goalSet).toBeNull();
    await flush();
    expect(apiMocks.setGoal).toHaveBeenCalledWith('c1', null);
    expect(useChatStore.getState().chats['c1']!.goalSet).toEqual(set);
    expect(toastText(useUiStore.getState().errors.at(-1)!)).toBe('Clear goal failed: host offline');
  });
});

describe('Tasks', () => {
  it('with no list yet: nothing until the menu summons it, then the sheet opens on the add row', () => {
    seed();
    useUiStore.getState().setTaskAddChatId(null);
    const r = renderRN(<Harness />);
    expect(queryHost(r.root, byTestId('status-strip'))).toBeNull();
    actSync(() => useUiStore.getState().setTaskAddChatId('c1'));
    expect(hasText(findHost(r.root, byTestId('status-tasks-open')), 'Add tasks')).toBe(true);
    expect(queryHost(r.root, byTestId('task-add-input'))).not.toBeNull();
    expect(queryHost(r.root, byTestId('status-chip-tasks'))).not.toBeNull();
    actSync(() => findHost(r.root, byTestId('status-sheet-backdrop')).props.onPress());
    expect(queryHost(r.root, byTestId('status-strip'))).toBeNull();
    expect(useUiStore.getState().taskAddChatId).toBeNull();
  });

  it('queues tasks as a draft and only writes the list on Done', async () => {
    seed({ todos: TODOS });
    const r = renderRN(<Harness />);
    openRow(r, 'status-tasks');
    for (const t of ['x', 'y', 'z']) {
      actSync(() => findHost(r.root, byTestId('task-add-input')).props.onChangeText(t));
      actSync(() => findHost(r.root, byTestId('task-add-input')).props.onSubmitEditing());
    }
    await flush();
    expect(apiMocks.setTodos).not.toHaveBeenCalled();
    expect(findAllHost(r.root, byTestId('task-draft-row'))).toHaveLength(3);
    expect(hasText(findHost(r.root, byTestId('status-tasks-open')), '3 queued')).toBe(true);

    actSync(() => findAllHost(r.root, byTestId('task-draft-delete-btn'))[1]!.props.onPress());
    actSync(() => findHost(r.root, byTestId('task-draft-done')).props.onPress());
    await flush();
    expect(apiMocks.setTodos).toHaveBeenCalledTimes(1);
    expect(apiMocks.setTodos).toHaveBeenCalledWith('c1', [
      ...TODOS,
      { text: 'x', status: 'pending' },
      { text: 'z', status: 'pending' },
    ]);
    expect(queryHost(r.root, byTestId('task-draft-row'))).toBeNull();
  });

  it('collapsed: the item in progress and done/total', () => {
    seed({ todos: TODOS });
    const r = renderRN(<Harness />);
    openSheet(r);
    tapRow(r, 'status-tasks');
    expect(hasText(findHost(r.root, byTestId('status-tasks-open')), 'Rebuild the index')).toBe(
      true,
    );
    expect(hasText(findHost(r.root, byTestId('status-chip-tasks')), '1/3')).toBe(true);
    expect(queryHost(r.root, byTestId('task-bar-list'))).toBeNull();
  });

  it('reads "All tasks done" once everything is complete', () => {
    seed({ todos: [{ text: 'a', status: 'completed' }] });
    const r = renderRN(<Harness />);
    openSheet(r);
    expect(hasText(findHost(r.root, byTestId('status-tasks-open')), 'All tasks done')).toBe(true);
  });

  it('expanded: cycling a status sends the WHOLE list', async () => {
    seed({ todos: TODOS });
    const r = renderRN(<Harness />);
    openRow(r, 'status-tasks');
    expect(findAllHost(r.root, byTestId('task-row'))).toHaveLength(3);
    actSync(() => findAllHost(r.root, byTestId('task-status-btn'))[2]!.props.onPress());
    await flush();
    expect(apiMocks.setTodos).toHaveBeenCalledWith('c1', [
      TODOS[0],
      TODOS[1],
      { text: 'Ship it', status: 'in_progress' },
    ]);
  });

  it('expanded: delete, rename and add each write the whole list', async () => {
    seed({ todos: TODOS });
    const r = renderRN(<Harness />);
    openRow(r, 'status-tasks');

    actSync(() => findAllHost(r.root, byTestId('task-delete-btn'))[0]!.props.onPress());
    await flush();
    expect(apiMocks.setTodos).toHaveBeenLastCalledWith('c1', [TODOS[1], TODOS[2]]);

    actSync(() => findAllHost(r.root, byTestId('task-text'))[0]!.props.onPress());
    actSync(() => findHost(r.root, byTestId('task-text-input')).props.onChangeText('Rebuild it'));
    actSync(() => findHost(r.root, byTestId('task-text-input')).props.onSubmitEditing());
    await flush();
    expect(apiMocks.setTodos).toHaveBeenLastCalledWith('c1', [
      { text: 'Rebuild it', status: 'in_progress' },
      TODOS[2],
    ]);

    actSync(() => findHost(r.root, byTestId('task-add-input')).props.onChangeText('  Tell Tom '));
    actSync(() => findHost(r.root, byTestId('task-add-input')).props.onSubmitEditing());
    actSync(() => findHost(r.root, byTestId('task-draft-done')).props.onPress());
    await flush();
    expect(apiMocks.setTodos).toHaveBeenLastCalledWith('c1', [
      { text: 'Rebuild it', status: 'in_progress' },
      TODOS[2],
      { text: 'Tell Tom', status: 'pending' },
    ]);
  });

  it('a refused edit reverts the list and raises a toast', async () => {
    seed({ todos: TODOS });
    apiMocks.setTodos.mockRejectedValueOnce(new Error('nope'));
    const r = renderRN(<Harness />);
    openRow(r, 'status-tasks');
    actSync(() => findAllHost(r.root, byTestId('task-delete-btn'))[0]!.props.onPress());
    await flush();
    expect(useChatStore.getState().chats['c1']!.todos).toEqual(TODOS);
    expect(toastText(useUiStore.getState().errors.at(-1)!)).toBe('Update tasks failed: nope');
  });
});

describe('Reminder', () => {
  it('one line at rest, the full reminder on tap, Clear reminder clears', async () => {
    seed({ reminder: 'Do not touch prod' });
    const r = renderRN(<Harness />);
    openSheet(r);
    tapRow(r, 'status-reminder');
    expect(queryHost(r.root, byTestId('reminder-full-text'))).toBeNull();
    expect(
      findHost(r.root, byTestId('status-reminder-open')).findAll((i) => i.props.numberOfLines === 1)
        .length,
    ).toBeGreaterThan(0);
    tapRowLocal(r);
    expect(hasText(findHost(r.root, byTestId('reminder-full-text')), 'Do not touch prod')).toBe(
      true,
    );
    actSync(() => findHost(r.root, byTestId('status-reminder-clear')).props.onPress());
    await flush();
    expect(apiMocks.setReminder).toHaveBeenCalledWith('c1', null);
    expect(queryHost(r.root, byTestId('status-chip-reminder'))).toBeNull();
  });

  it('shows the cadence only for a periodic reminder', () => {
    seed({ reminder: 'Principles', reminderEvery: { unit: 'turns', n: 10 } });
    const r = renderRN(<Harness />);
    openSheet(r);
    expect(hasText(findHost(r.root, byTestId('status-reminder-open')), 'every 10 turns')).toBe(
      true,
    );
    seed({ reminder: 'Principles', reminderEvery: null });
    const plain = renderRN(<Harness />);
    openSheet(plain);
    expect(hasText(findHost(plain.root, byTestId('status-reminder-open')), 'every')).toBe(false);
  });
});

function tapRowLocal(r: ReturnType<typeof renderRN>): void {
  actSync(() => findHost(r.root, byTestId('status-reminder-open')).props.onPress());
}

describe('Archived', () => {
  it('names the state and Unarchive restores it through the row-tools toggle', async () => {
    seed({ status: 'archived' });
    const r = renderRN(<Harness />);
    openSheet(r);
    expect(hasText(findHost(r.root, byTestId('status-archived')), 'Archived')).toBe(true);
    actSync(() => findHost(r.root, byTestId('status-archived-unarchive')).props.onPress());
    await flush();
    expect(apiMocks.archiveChat).toHaveBeenCalledWith('c1', false);
    expect(queryHost(r.root, byTestId('status-chip-archived'))).toBeNull();
  });
});

describe('Hidden', () => {
  it('names the state and Show moves the chat into the active list', async () => {
    seed({ hidden: true });
    const r = renderRN(<Harness />);
    openSheet(r);
    expect(hasText(findHost(r.root, byTestId('status-hidden')), 'Hidden')).toBe(true);
    actSync(() => findHost(r.root, byTestId('status-hidden-show')).props.onPress());
    await flush();
    expect(apiMocks.hideChat).toHaveBeenCalledWith('c1', false);
    expect(useChatStore.getState().chats['c1']?.hidden).toBe(false);
    expect(queryHost(r.root, byTestId('status-chip-hidden'))).toBeNull();
  });

  it('a refused Show puts the chat back in Hidden and says so', async () => {
    apiMocks.hideChat.mockRejectedValueOnce(new Error('host offline'));
    seed({ hidden: true });
    const r = renderRN(<Harness />);
    openSheet(r);
    actSync(() => findHost(r.root, byTestId('status-hidden-show')).props.onPress());
    await actAsync(async () => {});
    expect(useChatStore.getState().chats['c1']?.hidden).toBe(true);
    expect(queryHost(r.root, byTestId('status-chip-hidden'))).not.toBeNull();
    expect(useUiStore.getState().errors.map((e) => toastText(e))).toContain(
      'Show failed: host offline',
    );
  });

  it('an archived chat that keeps the flag shows Archived, not Hidden', () => {
    seed({ hidden: true, status: 'archived' });
    const r = renderRN(<Harness />);
    expect(queryHost(r.root, byTestId('status-chip-hidden'))).toBeNull();
    expect(queryHost(r.root, byTestId('status-chip-archived'))).not.toBeNull();
  });
});

function accounts(
  claude: boolean[],
  codex: { connected: boolean; kind: 'chatgpt' | 'apiKey' }[] = [],
): void {
  useSettingsStore.setState({
    data: {
      preferences: {},
      shared: {
        version: 1,
        secrets: {
          claude: claude.map((connected, i) => ({ id: `c${i}`, label: `c${i}`, connected })),
          codex: codex.map((a, i) => ({ id: `o${i}`, label: `o${i}`, ...a })),
          providerKeys: [],
        },
        hosts: [],
      },
    } as never,
  });
}

describe('Signed out (no account connected)', () => {
  it('shows a broken line when no shared account is connected, and links to Settings', () => {
    seed();
    const r = renderRN(<Harness />);
    expect(queryHost(r.root, byTestId('status-signed-out'))).toBeNull();
    actSync(() => accounts([false]));
    const line = findHost(r.root, byTestId('status-signed-out'));
    expect(hasText(line, 'Not signed in to Claude')).toBe(true);
    findHost(r.root, byTestId('status-signed-out-action')).props.onPress();
    expect(routerMock.push).toHaveBeenCalledWith('/(tabs)/settings');
    actSync(() => accounts([false, true]));
    expect(queryHost(r.root, byTestId('status-signed-out'))).toBeNull();
  });

  it('what a host reports does not matter: accounts are not tied to a host', () => {
    seed();
    actSync(() => accounts([true]));
    usePresenceStore.getState().setHostAccount({
      type: 'host.account',
      hostId: 'd1',
      backendId: 'claude-code',
      connected: false,
    });
    const r = renderRN(<Harness />);
    expect(queryHost(r.root, byTestId('status-signed-out'))).toBeNull();
  });

  it('says nothing before the settings have loaded', () => {
    seed();
    useSettingsStore.setState({ data: null });
    const r = renderRN(<Harness />);
    expect(queryHost(r.root, byTestId('status-signed-out'))).toBeNull();
  });
});

describe('Signed out (chat waiting for sign-in)', () => {
  it('a chat waiting for sign-in carries a Sign in action that goes to Settings', () => {
    accounts([true, false]);
    seed({ chatStatus: { state: 'waiting_for_sign_in', since: 1 } });
    const r = renderRN(<Harness />);
    expect(hasText(findHost(r.root, byTestId('status-signed-out')), 'Signed out of Claude')).toBe(
      true,
    );
    findHost(r.root, byTestId('status-signed-out-action')).props.onPress();
    expect(routerMock.push).toHaveBeenCalledWith('/(tabs)/settings');
  });

  it('is absent on a chat in any other state', () => {
    accounts([true]);
    seed({ chatStatus: { state: 'idle', since: 1 } });
    const r = renderRN(<Harness />);
    expect(queryHost(r.root, byTestId('status-signed-out'))).toBeNull();
  });

  it('with no account connected it is the one line, not two', () => {
    accounts([false]);
    seed({ chatStatus: { state: 'waiting_for_sign_in', since: 1 } });
    const r = renderRN(<Harness />);
    expect(findAllHost(r.root, byTestId('status-signed-out'))).toHaveLength(1);
    expect(hasText(findHost(r.root, byTestId('status-signed-out')), 'Not signed in')).toBe(true);
  });
});

describe('Retired local-model chat', () => {
  it('says it cannot continue, and New chat opens the new-chat screen on its folder, host and successor model', () => {
    accounts([true]);
    seed({ model: 'local/qwen3:8b' });
    const r = renderRN(<Harness />);
    expect(hasText(findHost(r.root, byTestId('status-retired-model')), 'cannot continue')).toBe(
      true,
    );
    findHost(r.root, byTestId('status-retired-model-action')).props.onPress();
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/new-chat',
      params: { hostId: 'd1', folder: '/home/tom/p', model: expect.stringContaining('qwen3:8b') },
    });
  });

  it('is absent on a chat on a current model', () => {
    accounts([true]);
    seed({ model: 'claude-sonnet-5' });
    const r = renderRN(<Harness />);
    expect(queryHost(r.root, byTestId('status-retired-model'))).toBeNull();
  });
});

describe('Usage limit', () => {
  it("is the rate-limit card's to say, so the status line carries no second line for it", () => {
    seed({
      chatStatus: {
        state: 'paused',
        since: 0,
        limit: { scope: 'session', message: '', next: 'ask' },
      },
    });
    const r = renderRN(<Harness />);
    expect(queryHost(r.root, byTestId('status-limit'))).toBeNull();
  });
});

describe('Connection', () => {
  it('a dropped link is a broken line that opens diagnostics; nothing shows while connected', () => {
    seed();
    const ok = renderRN(<Harness />);
    expect(queryHost(ok.root, byTestId('offline-banner'))).toBeNull();
    usePresenceStore.getState().setConnection('offline');
    useOutageStore.setState({ outageVisible: true });
    const r = renderRN(<Harness />);
    expect(queryHost(r.root, byTestId('offline-banner'))).not.toBeNull();
    actSync(() => findHost(r.root, byTestId('offline-banner-action')).props.onPress());
    expect(useUiStore.getState().diagnosticsOpen).toBe(true);
  });

  it('a chat the server says is offline is one line naming the host and when it was last seen', () => {
    seed({
      chatStatus: {
        state: 'host_offline',
        away: 'offline',
        awaySince: new Date(2026, 10, 30, 16, 41).getTime(),
        hostName: 'Mac',
        since: 1,
      },
    });
    const r = renderRN(<Harness />);
    expect(textOf(findHost(r.root, byTestId('host-banner')))).toContain('is offline');
    expect(textOf(findHost(r.root, byTestId('host-banner')))).toContain('Last seen 16:41');
  });

  it('host presence alone says nothing about a chat', () => {
    seed();
    usePresenceStore.setState({ hostOnline: false, hostsSeeded: true });
    const r = renderRN(<Harness />);
    expect(queryHost(r.root, byTestId('host-banner'))).toBeNull();
  });
});
