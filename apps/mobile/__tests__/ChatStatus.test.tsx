// The chat status (spec/15 § Chat detail → Status): the full-width lines, the slim icon line and
// the sheet; the About tier (wake, snooze, parent chat, job and provider context); and the Running
// tier (watches, processes, job ticks, the agent's browser and screen control), each reached through
// the real chat store so a write is proven to land on the row the screen renders from.
// (Delegate agents are covered in chatDetail.delegate.test.tsx.)

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, type ReactTestRenderer } from 'react-test-renderer';
import { errorCopy, type RunningItem, type TodoItem } from '@patch/wire';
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
  flush,
} from './testUtils/render';
import {
  outbox,
  useChatStore,
  useBrowserHandoffStore,
  usePresenceStore,
  type SettingsResponse,
} from '@patch/client';
import { useUiStore } from '../src/stores/uiStore';
import { useBrowserViewStore } from '../src/stores/browserViewStore';
import { routerMock } from './stubs/expo-router';
import { openRow, openSheet, tapRow } from './testUtils/status';
import { toastText } from './helpers/errorTitle';
import { putSettings } from './testUtils/settingsFixtures';
import { mockClientApi } from './testUtils/mockClientApi';
import { resetOutbox } from './testUtils/outbox';
import { takeTerminalCommand } from '../src/lib/hostTerminal';
import '../src/stores/pendingRows';

const ws = vi.hoisted(() => ({ safeSend: vi.fn(), send: vi.fn() }));
vi.mock('../src/api/ws', () => ({ getWs: () => ws }));

const apiMocks = vi.hoisted(() => ({
  setGoal: vi.fn(async () => undefined),
  setReminder: vi.fn(async () => undefined),
  setTodos: vi.fn(async () => undefined),
  archiveChat: vi.fn(async () => undefined),
  hideChat: vi.fn(async (): Promise<unknown> => undefined),
  setLoop: vi.fn(async (..._a: unknown[]): Promise<unknown> => undefined),
  snoozeChat: vi.fn(async (..._a: unknown[]): Promise<unknown> => undefined),
  getJob: vi.fn(async (..._a: unknown[]): Promise<unknown> => ({ id: 'j_bus', name: 'bus check' })),
  watchOutput: vi.fn(async () => ({ output: '' })),
  chatJobTicks: vi.fn(async () => ({ jobs: [] as unknown[] })),
  getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
  stopComputerUse: vi.fn(async () => ({ hostId: 'd1', active: false, tabs: 0 })),
}));
mockClientApi(apiMocks);

const { ChatStatus } = await import('../src/components/chat/status/ChatStatus');
const { useChatStatus } = await import('../src/components/chat/status/useChatStatus');

function StatusHarness({
  chatId = 'c1',
  review = () => {},
}: {
  chatId?: string;
  review?: () => void;
}): React.ReactElement {
  const row = useChatStore((s) => s.chats[chatId]);
  const status = useChatStatus(chatId, row, review);
  return <ChatStatus chatId={chatId} status={status} />;
}

describe('status line and sheet', () => {
  const review = vi.fn();

  function Harness(): React.ReactElement {
    return <StatusHarness review={review} />;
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

  const settle = async (): Promise<void> => {
    await Promise.resolve();
    await Promise.resolve();
  };

  beforeEach(() => {
    vi.clearAllMocks();
    resetOutbox();
    mockClientApi({ archiveChat: apiMocks.archiveChat, hideChat: apiMocks.hideChat });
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
      seed({ todos: TODOS, reminder: 'Careful', status: 'archived' });
      const r = renderRN(<Harness />);
      const ids = findAllHost(r.root, (i) =>
        String(i.props.testID ?? '').startsWith('status-chip-'),
      ).map((i) => i.props.testID);
      expect(ids).toEqual(['status-chip-tasks', 'status-chip-reminder', 'status-chip-archived']);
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
        todos: TODOS,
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
      actSync(() => findHost(r.root, byTestId('status-sheet-scrim')).props.onPress());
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
      await settle();
      expect(apiMocks.setTodos).not.toHaveBeenCalled();
      expect(findAllHost(r.root, byTestId('task-draft-row'))).toHaveLength(3);
      expect(hasText(findHost(r.root, byTestId('status-tasks-open')), '3 queued')).toBe(true);

      actSync(() => findAllHost(r.root, byTestId('task-draft-delete-btn'))[1]!.props.onPress());
      actSync(() => findHost(r.root, byTestId('task-draft-done')).props.onPress());
      await settle();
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
      await settle();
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
      await settle();
      expect(apiMocks.setTodos).toHaveBeenLastCalledWith('c1', [TODOS[1], TODOS[2]]);

      actSync(() => findAllHost(r.root, byTestId('task-text'))[0]!.props.onPress());
      actSync(() => findHost(r.root, byTestId('task-text-input')).props.onChangeText('Rebuild it'));
      actSync(() => findHost(r.root, byTestId('task-text-input')).props.onSubmitEditing());
      await settle();
      expect(apiMocks.setTodos).toHaveBeenLastCalledWith('c1', [
        { text: 'Rebuild it', status: 'in_progress' },
        TODOS[2],
      ]);

      actSync(() => findHost(r.root, byTestId('task-add-input')).props.onChangeText('  Tell Tom '));
      actSync(() => findHost(r.root, byTestId('task-add-input')).props.onSubmitEditing());
      actSync(() => findHost(r.root, byTestId('task-draft-done')).props.onPress());
      await settle();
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
      await settle();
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
        findHost(r.root, byTestId('status-reminder-open')).findAll(
          (i) => i.props.numberOfLines === 1,
        ).length,
      ).toBeGreaterThan(0);
      tapRowLocal(r);
      expect(hasText(findHost(r.root, byTestId('reminder-full-text')), 'Do not touch prod')).toBe(
        true,
      );
      actSync(() => findHost(r.root, byTestId('status-reminder-clear')).props.onPress());
      await settle();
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
      await settle();
      await vi.waitFor(() =>
        expect(apiMocks.archiveChat).toHaveBeenCalledWith('c1', false, expect.anything()),
      );
      expect(useChatStore.getState().chats['c1']?.status).toBe('active');
    });
  });

  describe('Hidden', () => {
    it('names the state and Show moves the chat into the active list', async () => {
      seed({ hidden: true });
      const r = renderRN(<Harness />);
      openSheet(r);
      expect(hasText(findHost(r.root, byTestId('status-hidden')), 'Hidden')).toBe(true);
      actSync(() => findHost(r.root, byTestId('status-hidden-show')).props.onPress());
      await settle();
      await vi.waitFor(() =>
        expect(apiMocks.hideChat).toHaveBeenCalledWith('c1', false, expect.anything()),
      );
      expect(useChatStore.getState().chats['c1']?.hidden).toBe(false);
    });

    it('a refused Show stays as a change that was not sent, with no toast', async () => {
      apiMocks.hideChat.mockRejectedValueOnce(new Error('host offline'));
      seed({ hidden: true });
      const r = renderRN(<Harness />);
      openSheet(r);
      actSync(() => findHost(r.root, byTestId('status-hidden-show')).props.onPress());
      await actAsync(async () => {});
      expect(outbox.list()[0]?.failure?.detail).toContain('host offline');
      expect(useUiStore.getState().errors).toEqual([]);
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
    putSettings({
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
    it("a dropped link adds no line to the chat: the Offline line is the root layout's", () => {
      seed();
      usePresenceStore.getState().setConnection('offline');
      const r = renderRN(<Harness />);
      expect(queryHost(r.root, byTestId('offline-banner'))).toBeNull();
    });

    it('an away host adds no line to the chat: the Offline line says it', () => {
      seed({
        chatStatus: {
          state: 'host_offline',
          away: 'offline',
          awaySince: 1,
          hostName: 'Mac',
          since: 1,
        },
      });
      const r = renderRN(<Harness />);
      expect(queryHost(r.root, byTestId('host-banner'))).toBeNull();
    });
  });
});

describe('About this chat', () => {
  const NOW = 1_800_000_000_000;

  function seed(extra: Record<string, unknown> = {}): void {
    useChatStore.getState().hydrate([
      {
        chatId: 'c1',
        name: 'bus watch',
        hostId: 'd1',
        folder: '~/f',
        chatStatus: { state: 'idle', since: 0 },
        permissionMode: 'bypassPermissions',
        status: 'active',
        pinned: false,
        pinnedAt: null,
        lastUpdated: 0,
        ...extra,
      },
    ]);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    resetOutbox();
    mockClientApi({ snoozeChat: apiMocks.snoozeChat });
    useChatStore.getState()._reset();
    useUiStore.setState({ errors: [] });
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.setState({ hostOnline: true, hostsSeeded: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('wake', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(NOW);
    });

    it('no icon without a pending wake', () => {
      seed();
      const r = renderRN(<StatusHarness />);
      expect(queryHost(r.root, byTestId('status-chip-wake'))).toBeNull();
    });

    it('the row shows the message and a live countdown, and reads "now" once overdue', () => {
      seed({ pendingWake: { message: 'nag about bed', fireAt: NOW + 2 * 60_000 + 5_000 } });
      const r = renderRN(<StatusHarness />);
      openSheet(r);
      expect(hasText(findHost(r.root, byTestId('status-wake')), 'nag about bed')).toBe(true);
      expect(hasText(findHost(r.root, byTestId('status-wake')), 'in 2m 5s')).toBe(true);
      act(() => {
        vi.advanceTimersByTime(6_000);
      });
      expect(hasText(findHost(r.root, byTestId('status-wake')), 'in 1m 59s')).toBe(true);
      seed({ pendingWake: { message: 'overdue', fireAt: NOW - 1_000 } });
      const late = renderRN(<StatusHarness />);
      openSheet(late);
      expect(hasText(findHost(late.root, byTestId('status-wake')), 'now')).toBe(true);
    });

    it('warns when the chat is paused on a limit, naming the limit and when it comes back', () => {
      seed({
        pendingWake: { message: 'check', fireAt: NOW + 9 * 60_000 },
        chatStatus: { state: 'paused', reason: 'session', resetsAt: NOW + 3_600_000, since: 0 },
      });
      const r = renderRN(<StatusHarness />);
      openSheet(r);
      expect(textOf(findHost(r.root, byTestId('status-wake')))).toMatch(
        /in 9m · paused · waiting for credit · resumes /,
      );
    });

    it('the full message opens on tap; a one-shot wake is read-only there', () => {
      const long = 'check whether the bus has left and report back with the platform number';
      seed({ pendingWake: { message: long, fireAt: NOW + 60_000 } });
      const r = renderRN(<StatusHarness />);
      openRow(r, 'status-wake');
      expect(textOf(findHost(r.root, byTestId('wake-modal-message')))).toBe(long);
      expect(queryHost(r.root, byTestId('wake-modal-input'))).toBeNull();
    });

    it('a loop is editable and saves by re-arming at the same interval', async () => {
      seed({ pendingWake: { message: 'poll', fireAt: NOW + 60_000, every: 600_000 } });
      const r = renderRN(<StatusHarness />);
      openRow(r, 'status-wake');
      expect(findHost(r.root, byTestId('wake-modal-input')).props.value).toBe('poll');
      actSync(() =>
        findHost(r.root, byTestId('wake-modal-input')).props.onChangeText('poll the bus times'),
      );
      await actAsync(async () => {
        findHost(r.root, byTestId('wake-modal-save')).props.onPress();
      });
      expect(apiMocks.setLoop).toHaveBeenCalledWith('c1', {
        message: 'poll the bus times',
        every: 600,
      });
    });

    it('a refused save says so', async () => {
      apiMocks.setLoop.mockRejectedValueOnce(new Error('nope'));
      seed({ pendingWake: { message: 'poll', fireAt: NOW + 60_000, every: 600_000 } });
      const r = renderRN(<StatusHarness />);
      openRow(r, 'status-wake');
      actSync(() => findHost(r.root, byTestId('wake-modal-input')).props.onChangeText('x'));
      await actAsync(async () => {
        findHost(r.root, byTestId('wake-modal-save')).props.onPress();
      });
      expect(useUiStore.getState().errors.length).toBe(1);
    });

    it('Cancel wake clears a one-shot; Stop loop stops a loop', async () => {
      seed({ pendingWake: { message: 'check', fireAt: NOW + 60_000 } });
      const r = renderRN(<StatusHarness />);
      openRow(r, 'status-wake');
      expect(hasText(findHost(r.root, byTestId('status-wake-cancel')), 'Cancel wake')).toBe(true);
      await actAsync(async () => {
        findHost(r.root, byTestId('status-wake-cancel')).props.onPress();
      });
      expect(apiMocks.setLoop).toHaveBeenCalledWith('c1', null);

      seed({ pendingWake: { message: 'poll', fireAt: NOW + 60_000, every: 600_000 } });
      const loop = renderRN(<StatusHarness />);
      openRow(loop, 'status-wake');
      expect(hasText(findHost(loop.root, byTestId('status-wake-cancel')), 'Stop loop')).toBe(true);
    });

    it('a refused cancel says so', async () => {
      apiMocks.setLoop.mockRejectedValueOnce(new Error('nope'));
      seed({ pendingWake: { message: 'check', fireAt: NOW + 60_000 } });
      const r = renderRN(<StatusHarness />);
      openRow(r, 'status-wake');
      await actAsync(async () => {
        findHost(r.root, byTestId('status-wake-cancel')).props.onPress();
      });
      expect(useUiStore.getState().errors.length).toBe(1);
    });
  });

  describe('snoozed', () => {
    it('is quiet when not snoozed, or once the wake time has passed (derived from the clock)', () => {
      seed();
      const none = renderRN(<StatusHarness />);
      expect(queryHost(none.root, byTestId('status-chip-snoozed'))).toBeNull();
      seed({ snoozedUntil: Date.now() - 1 });
      const past = renderRN(<StatusHarness />);
      expect(queryHost(past.root, byTestId('status-chip-snoozed'))).toBeNull();
    });

    it('names the wake time; Unsnooze asks the server', async () => {
      seed({ snoozedUntil: Date.now() + 60 * 60_000 });
      const r = renderRN(<StatusHarness />);
      openSheet(r);
      expect(hasText(findHost(r.root, byTestId('status-snoozed')), 'Snoozed until')).toBe(true);
      actSync(() => findHost(r.root, byTestId('status-snoozed-unsnooze')).props.onPress());
      await vi.waitFor(() =>
        expect(apiMocks.snoozeChat).toHaveBeenCalledWith('c1', null, undefined, expect.anything()),
      );
    });

    it('a refused unsnooze stays in the outbox as not sent and raises no toast', async () => {
      apiMocks.snoozeChat.mockRejectedValueOnce(new Error('boom'));
      const wake = Date.now() + 60_000;
      seed({ snoozedUntil: wake });
      const r = renderRN(<StatusHarness />);
      openSheet(r);
      actSync(() => findHost(r.root, byTestId('status-snoozed-unsnooze')).props.onPress());
      await vi.waitFor(() => {
        expect(outbox.list()[0]?.failure?.detail).toContain('boom');
      });
      expect(useUiStore.getState().errors).toEqual([]);
    });
  });

  describe('parent chat', () => {
    beforeEach(() => {
      useChatStore.setState((s) => ({
        chats: { ...s.chats, p1: { chatId: 'p1', name: 'planner' } as never },
      }));
    });

    it('nothing for a chat no other chat launched', () => {
      seed();
      const r = renderRN(<StatusHarness />);
      expect(queryHost(r.root, byTestId('status-chip-parent'))).toBeNull();
    });

    it('names the launching chat and opens it, leaving the sheet', () => {
      seed({ parentChatId: 'p1' });
      useChatStore.setState((s) => ({
        chats: { ...s.chats, p1: { chatId: 'p1', name: 'planner' } as never },
      }));
      const r = renderRN(<StatusHarness />);
      openSheet(r);
      expect(
        hasText(findHost(r.root, byTestId('status-parent')), 'Started by "planner" chat'),
      ).toBe(true);
      actSync(() => findHost(r.root, byTestId('status-parent-open')).props.onPress());
      expect(routerMock.push).toHaveBeenCalledWith('/chats/p1');
      expect(queryHost(r.root, byTestId('status-sheet'))).toBeNull();
    });

    it('still shows when the parent is unknown to this device, using the spawn frame name if it has one', () => {
      seed({ parentChatId: 'gone' });
      const r = renderRN(<StatusHarness />);
      openSheet(r);
      expect(hasText(findHost(r.root, byTestId('status-parent')), 'Started by another chat')).toBe(
        true,
      );
      seed({ parentChatId: 'gone', parentChatName: 'builder' });
      const named = renderRN(<StatusHarness />);
      openSheet(named);
      expect(
        hasText(findHost(named.root, byTestId('status-parent')), 'Started by "builder" chat'),
      ).toBe(true);
    });
  });

  describe('job that created the chat', () => {
    it('nothing for a chat no job created', () => {
      seed();
      const r = renderRN(<StatusHarness />);
      expect(queryHost(r.root, byTestId('status-chip-job'))).toBeNull();
    });

    it('names the job and opens it', async () => {
      seed({ jobId: 'j_bus' });
      const r = renderRN(<StatusHarness />);
      await flush();
      openSheet(r);
      expect(hasText(findHost(r.root, byTestId('status-job')), 'Run by "bus check" job')).toBe(
        true,
      );
      actSync(() => findHost(r.root, byTestId('status-job-open')).props.onPress());
      expect(routerMock.push).toHaveBeenCalledWith('/settings/job-editor?id=j_bus');
    });

    it('says so when the job cannot be loaded', async () => {
      apiMocks.getJob.mockRejectedValue(new Error('gone'));
      seed({ jobId: 'j_bus' });
      const r = renderRN(<StatusHarness />);
      await flush();
      expect(
        hasText(findHost(r.root, byTestId('status-job-error')), 'Failed to load job: gone'),
      ).toBe(true);
    });
  });

  describe('provider context', () => {
    function provider(seq: number, providerType: string, label: string, text: string): void {
      useChatStore.getState().applyEvent({
        type: 'chat.provider_context',
        chatId: 'c1',
        seq,
        providerType,
        label,
        text,
      });
    }
    function verbosity(v: 'off' | 'summary' | 'full'): void {
      putSettings({ preferences: { providerContextVerbosity: v } } as unknown as SettingsResponse);
    }
    beforeEach(() => {
      seed();
      provider(1, 'model', 'Model', 'You are powered by Sonnet 5.');
      provider(2, 'total_tokens_reminder', 'Tokens remaining', '900 tokens left');
      provider(3, 'total_tokens_reminder', 'Tokens remaining', '800 tokens left');
    });

    it('one row per category in first-seen order, counting repeats, collapsed by default', () => {
      const r = renderRN(<StatusHarness />);
      expect(hasText(findHost(r.root, byTestId('status-chip-context')), '2')).toBe(true);
      openRow(r, 'status-context');
      const summaries = findAllHost(r.root, byTestId('provider-context-summary'));
      expect(summaries).toHaveLength(2);
      expect(hasText(summaries[0]!, 'Model')).toBe(true);
      expect(hasText(summaries[1]!, 'Tokens remaining ×2')).toBe(true);
      expect(queryHost(r.root, byTestId('provider-context-detail'))).toBeNull();
      actSync(() => summaries[1]!.props.onPress());
      expect(
        hasText(findHost(r.root, byTestId('provider-context-detail')), '800 tokens left'),
      ).toBe(true);
    });

    it('nothing on a chat that has received none', () => {
      useChatStore.getState()._reset();
      seed();
      const r = renderRN(<StatusHarness />);
      expect(queryHost(r.root, byTestId('status-chip-context'))).toBeNull();
    });

    it('off hides it; full opens every row and a tap still closes one', () => {
      verbosity('off');
      const off = renderRN(<StatusHarness />);
      expect(queryHost(off.root, byTestId('status-chip-context'))).toBeNull();
      off.unmount();
      verbosity('full');
      const full = renderRN(<StatusHarness />);
      openRow(full, 'status-context');
      expect(findAllHost(full.root, byTestId('provider-context-detail'))).toHaveLength(2);
      actSync(() =>
        findAllHost(full.root, byTestId('provider-context-summary'))[0]!.props.onPress(),
      );
      expect(findAllHost(full.root, byTestId('provider-context-detail'))).toHaveLength(1);
    });
  });
});

describe('Running', () => {
  function seed(chatId = 'c1'): void {
    useChatStore.getState().hydrate([
      {
        chatId,
        hostId: 'd1',
        permissionMode: 'bypassPermissions' as const,
        name: 'deploy',
        folder: 'foo',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        lastUpdated: 0,
      },
    ]);
  }

  function setRunning(
    items: RunningItem[],
    problems?: Array<{ kind: 'process'; message: string }>,
  ): void {
    act(() => {
      useChatStore.getState().applyEvent({ type: 'chat.running', chatId: 'c1', items, problems });
    });
  }

  type Watch = Extract<RunningItem, { kind: 'watch' }>;
  type Proc = Extract<RunningItem, { kind: 'process' }>;

  const watch = (over: Partial<Watch> = {}): Watch => ({
    kind: 'watch',
    id: 't1',
    label: 'Build web package to compile CSS',
    command: 'pnpm --filter @patch/web build',
    outputFile: '/data/chats/c1/watch/t1.output',
    status: 'running',
    startedAt: 0,
    canStop: true,
    ...over,
  });

  const proc = (over: Partial<Proc> = {}): Proc => ({
    kind: 'process',
    id: '4321:77',
    pid: 4321,
    label: 'node long-run.js --flag',
    command: 'node long-run.js --flag',
    status: 'running',
    startedAt: Date.now() - 20 * 60_000,
    canStop: true,
    ...over,
  });

  const backgroundCount = (r: ReactTestRenderer): string =>
    textOf(findHost(r.root, byTestId('status-chip-background')));

  const tick = async (): Promise<void> => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  beforeEach(() => {
    useChatStore.getState()._reset();
    useBrowserHandoffStore.getState().reset();
    useBrowserViewStore.setState({ views: {} });
    routerMock.push.mockClear();
    ws.safeSend.mockReset();
    for (const m of Object.values(apiMocks)) m.mockClear();
    apiMocks.watchOutput.mockResolvedValue({ output: '' });
    apiMocks.chatJobTicks.mockResolvedValue({ jobs: [] });
    seed();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('the running list', () => {
    it('nothing renders when nothing runs', async () => {
      const r = renderRN(<StatusHarness />);
      await tick();
      expect(queryHost(r.root, byTestId('status-strip'))).toBeNull();
    });

    it('a watch is a command row with its clock; the clock ticks without any new list', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(1_800_000_000_000);
      const r = renderRN(<StatusHarness />);
      setRunning([watch({ startedAt: 1_800_000_000_000 - 3_000 })]);
      expect(backgroundCount(r)).toBe('1');
      openSheet(r);
      const row = findHost(r.root, byTestId('status-task'));
      expect(hasText(row, 'Build web package to compile CSS')).toBe(true);
      expect(hasText(row, 'command')).toBe(true);
      expect(hasText(row, '3s')).toBe(true);
      await act(async () => {
        vi.advanceTimersByTime(2_000);
      });
      expect(hasText(findHost(r.root, byTestId('status-task')), '5s')).toBe(true);
    });

    it('a new list replaces the old one', () => {
      const r = renderRN(<StatusHarness />);
      setRunning([watch({ id: 'a' }), watch({ id: 'b' })]);
      expect(backgroundCount(r)).toBe('2');
      setRunning([watch({ id: 'b' })]);
      expect(backgroundCount(r)).toBe('1');
      setRunning([]);
      expect(queryHost(r.root, byTestId('status-strip'))).toBeNull();
    });

    it('expanding a watch shows the command and log; Terminal tails its output file', async () => {
      apiMocks.watchOutput.mockResolvedValue({ output: 'compiling\nlinking' });
      const r = renderRN(<StatusHarness />);
      setRunning([watch()]);
      openRow(r, 'status-task');
      await tick();
      expect(textOf(findHost(r.root, byTestId('background-task-modal-command')))).toBe(
        'pnpm --filter @patch/web build',
      );
      expect(textOf(findHost(r.root, byTestId('background-task-modal-log-text')))).toBe(
        'compiling\nlinking',
      );
      actSync(() => findHost(r.root, byTestId('status-task-terminal')).props.onPress());
      expect(routerMock.push).toHaveBeenCalledWith({
        pathname: '/hosts/[hostId]/terminal',
        params: {
          hostId: 'd1',
          folder: 'foo',
          run: expect.any(String),
        },
      });
      const [route] = routerMock.push.mock.lastCall as [{ params: { run: string } }];
      expect(takeTerminalCommand(route.params.run, 'd1', 'foo')).toBe(
        "tail -n 200 -f '/data/chats/c1/watch/t1.output'",
      );
    });

    it('says so when the log cannot be loaded', async () => {
      apiMocks.watchOutput.mockRejectedValue(new Error('daemon_timeout'));
      const r = renderRN(<StatusHarness />);
      setRunning([watch()]);
      openRow(r, 'status-task');
      await tick();
      expect(textOf(findHost(r.root, byTestId('background-task-modal-log-error')))).toContain(
        'daemon_timeout',
      );
    });

    it('the log has Retry after a refusal, and waits without Retry while the link is down', async () => {
      apiMocks.watchOutput.mockRejectedValueOnce(new Error('daemon_timeout'));
      apiMocks.watchOutput.mockResolvedValue({ output: 'compiled' });
      const r = renderRN(<StatusHarness />);
      setRunning([watch()]);
      openRow(r, 'status-task');
      await tick();
      expect(queryHost(r.root, byTestId('not-loaded-retry'))).not.toBeNull();
      actSync(() => findHost(r.root, byTestId('not-loaded-retry')).props.onPress());
      await tick();
      expect(textOf(findHost(r.root, byTestId('background-task-modal-log-text')))).toBe('compiled');

      apiMocks.watchOutput.mockReturnValue(new Promise(() => {}));
      usePresenceStore.getState().setConnection('offline');
      const w = renderRN(<StatusHarness />);
      setRunning([watch()]);
      openRow(w, 'status-task');
      await tick();
      expect(hasText(w.root, "Opens when you're back online")).toBe(true);
      expect(queryHost(w.root, byTestId('not-loaded-retry'))).toBeNull();
    });

    it('a log slower than the poll still arrives: a poll joins the ask under way', async () => {
      vi.useFakeTimers();
      try {
        apiMocks.watchOutput.mockImplementation(
          () => new Promise((r) => setTimeout(() => r({ output: 'compiled slowly' }), 8_000)),
        );
        const r = renderRN(<StatusHarness />);
        setRunning([watch()]);
        openRow(r, 'status-task');
        await act(async () => void (await vi.advanceTimersByTimeAsync(8_500)));
        expect(textOf(findHost(r.root, byTestId('background-task-modal-log-text')))).toBe(
          'compiled slowly',
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('Stop asks the host to stop that item, whatever its kind', () => {
      const r = renderRN(<StatusHarness />);
      setRunning([watch(), proc()]);
      openRow(r, 'status-task');
      actSync(() => findHost(r.root, byTestId('status-task-stop')).props.onPress());
      expect(ws.safeSend).toHaveBeenCalledWith({
        type: 'chat.running_stop',
        chatId: 'c1',
        itemId: 't1',
      });
      actSync(() => findHost(r.root, byTestId('status-stray-stop')).props.onPress());
      expect(ws.safeSend).toHaveBeenCalledWith({
        type: 'chat.running_stop',
        chatId: 'c1',
        itemId: '4321:77',
      });
    });

    it('Stop all appears only with two or more stoppable, and stops each', () => {
      const one = renderRN(<StatusHarness />);
      setRunning([watch({ id: 't1' })]);
      openSheet(one);
      expect(queryHost(one.root, byTestId('status-stop-all'))).toBeNull();
      one.unmount();

      const r = renderRN(<StatusHarness />);
      setRunning([
        watch({ id: 't1' }),
        watch({ id: 't2' }),
        watch({ id: 't3', status: 'done', canStop: false, endedAt: 5 }),
      ]);
      openSheet(r);
      actSync(() => findHost(r.root, byTestId('status-stop-all')).props.onPress());
      expect(ws.safeSend).toHaveBeenCalledTimes(2);
    });

    it('ended items are not counted and show only behind "Show ended"', () => {
      const r = renderRN(<StatusHarness />);
      setRunning([
        watch({ id: 't1' }),
        watch({ id: 't2', status: 'done', canStop: false, endedAt: 9, label: 'done one' }),
        proc({ id: '9:1', status: 'stopped', canStop: false, endedAt: 9 }),
      ]);
      expect(backgroundCount(r)).toBe('1');
      openSheet(r);
      expect(findAllHost(r.root, byTestId('status-task'))).toHaveLength(1);
      expect(findAllHost(r.root, byTestId('status-stray'))).toHaveLength(0);
      actSync(() => findHost(r.root, byTestId('status-show-ended')).props.onPress());
      const rows = findAllHost(r.root, byTestId('status-task'));
      expect(rows).toHaveLength(2);
      expect(queryHost(rows[1]!, byTestId('status-task-stop'))).toBeNull();
      expect(findAllHost(r.root, byTestId('status-stray'))).toHaveLength(1);
    });

    it('lists a process by its command with elapsed time', () => {
      const r = renderRN(<StatusHarness />);
      setRunning([proc()]);
      openSheet(r);
      const row = findHost(r.root, byTestId('status-stray'));
      expect(hasText(row, 'node long-run.js --flag')).toBe(true);
      expect(textOf(row)).toMatch(/20m/);
    });

    it('a problem is a broken line, not an empty list', () => {
      const r = renderRN(<StatusHarness />);
      setRunning([], [{ kind: 'process', message: 'daemon_timeout' }]);
      expect(hasText(findHost(r.root, byTestId('status-strays-error')), 'daemon_timeout')).toBe(
        true,
      );
    });

    it('a thousand items is one list: the sheet shows the live ones and counts them', () => {
      const r = renderRN(<StatusHarness />);
      setRunning(Array.from({ length: 1000 }, (_, i) => proc({ id: `${i}:1`, pid: i + 1 })));
      expect(backgroundCount(r)).toBe('1000');
    });
  });

  describe('the background count', () => {
    it('counts every kind of live thing together, not one chip per kind', async () => {
      apiMocks.chatJobTicks.mockResolvedValue({
        jobs: [
          {
            jobId: 'j1',
            name: 'Resume',
            trigger: 'cron' as const,
            schedule: '*/5 * * * *',
            nextFireAt: 1,
            periodMs: 300_000,
          },
        ],
      });
      const r = renderRN(<StatusHarness />);
      setRunning([watch()]);
      await tick();
      expect(backgroundCount(r)).toBe('2');
      expect(
        findAllHost(r.root, (i) => String(i.props.testID ?? '').startsWith('status-chip-')),
      ).toHaveLength(1);
    });
  });

  describe('job ticks', () => {
    const NOW = 1_800_000_000_000;
    const job = {
      jobId: 'j1',
      name: 'Resume Cadence Delivery',
      trigger: 'cron' as const,
      schedule: '*/5 * * * *',
      nextFireAt: NOW + 134_000,
      periodMs: 300_000,
    };

    it('a scheduled job is a running row with its cadence and a live countdown', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(NOW);
      apiMocks.chatJobTicks.mockResolvedValue({ jobs: [job] });
      const r = renderRN(<StatusHarness chatId="c5" />);
      seed('c5');
      await act(async () => {
        await Promise.resolve();
      });
      expect(backgroundCount(r)).toBe('1');
      openSheet(r);
      const row = findHost(r.root, byTestId('status-job-tick'));
      expect(hasText(row, 'Resume Cadence Delivery')).toBe(true);
      expect(hasText(row, 'job · every 5m')).toBe(true);
      expect(hasText(row, 'next 2m 14s')).toBe(true);
      await act(async () => {
        vi.advanceTimersByTime(4_000);
      });
      expect(hasText(findHost(r.root, byTestId('status-job-tick')), 'next 2m 10s')).toBe(true);
    });

    it('renders nothing when no job targets the chat', async () => {
      const r = renderRN(<StatusHarness chatId="c6" />);
      await tick();
      expect(queryHost(r.root, byTestId('status-strip'))).toBeNull();
    });

    it('says so when the jobs cannot be loaded', async () => {
      apiMocks.chatJobTicks.mockRejectedValue(new Error('boom'));
      const r = renderRN(<StatusHarness chatId="c7" />);
      await tick();
      expect(hasText(findHost(r.root, byTestId('status-jobs-error')), 'boom')).toBe(true);
    });
  });

  describe('the agent’s browser', () => {
    const status = (over: Record<string, unknown> = {}) =>
      ({
        type: 'patch.browser_view.status',
        chatId: 'c1',
        active: true,
        action: 'Clicking',
        tabs: [{ tabId: 't1', url: 'https://www.gwr.com/a?x=1', handedOff: false }],
        ...over,
      }) as never;
    const waiting = {
      type: 'patch.browser_handoff.state' as const,
      chatId: 'c1',
      handoffId: 'h1',
      tabId: 't1',
      status: 'waiting' as const,
      reason: 'Sign in to Example',
      startedAt: 1,
    };

    it('is a running row saying what it is for and for how long; Stop tells the host', async () => {
      useChatStore.setState((s) => ({
        timelines: {
          ...s.timelines,
          c1: [
            { kind: 'tool_call', tool: 'mcp__patch__patch_browser_open', callId: 'k', seq: 1 },
          ] as never,
        },
        toolRunSummaries: {
          ...s.toolRunSummaries,
          c1: { k: { callIds: ['k'], summary: 'Comparing Saturday trains…', live: true } },
        },
      }));
      act(() =>
        useBrowserHandoffStore.getState().applyStatus(status({ since: Date.now() - 61_000 })),
      );
      const r = renderRN(<StatusHarness />);
      expect(backgroundCount(r)).toBe('1');
      openSheet(r);
      const row = findHost(r.root, byTestId('status-browser'));
      expect(hasText(row, 'Comparing Saturday trains')).toBe(true);
      expect(hasText(row, 'browser')).toBe(true);
      expect(textOf(row)).toMatch(/1m 0\ds/);
      // Stop lives with the live card, which a tap brings up.
      actSync(() => findHost(r.root, byTestId('status-browser-open')).props.onPress());
      expect(useBrowserViewStore.getState().views.c1).toBe('card');
      act(() => findHost(r.root, byTestId('status-browser-stop')).props.onPress());
      expect(ws.safeSend).toHaveBeenCalledWith({ type: 'patch.browser_view.stop', chatId: 'c1' });
      // Tapping again hides the card.
      actSync(() => findHost(r.root, byTestId('status-browser-open')).props.onPress());
      expect(useBrowserViewStore.getState().views.c1).toBeUndefined();
    });

    it('the live card is reachable from the row', () => {
      act(() => useBrowserHandoffStore.getState().applyStatus(status()));
      const r = renderRN(<StatusHarness />);
      openSheet(r);
      expect(queryHost(r.root, byTestId('browser-handoff'))).toBeNull();
      actSync(() => findHost(r.root, byTestId('status-browser-open')).props.onPress());
      expect(queryHost(r.root, byTestId('browser-handoff'))).not.toBeNull();
    });

    it('goes when nothing is open any more', () => {
      act(() => useBrowserHandoffStore.getState().applyStatus(status()));
      const r = renderRN(<StatusHarness />);
      expect(queryHost(r.root, byTestId('status-strip'))).not.toBeNull();
      act(() => useBrowserHandoffStore.getState().applyStatus(status({ active: false, tabs: [] })));
      expect(queryHost(r.root, byTestId('status-strip'))).toBeNull();
    });

    it('when the agent needs the user there is no status line: the sign-in card in the transcript is the prompt', () => {
      act(() => {
        useBrowserHandoffStore.getState().applyStatus(status());
        useBrowserHandoffStore.getState().applyState(waiting);
      });
      const r = renderRN(<StatusHarness />);
      expect(queryHost(r.root, byTestId('browser-status'))).toBeNull();
      expect(queryHost(r.root, byTestId('status-strip'))).toBeNull();
    });
  });

  describe('screen control', () => {
    const session = (over: Record<string, unknown> | null | undefined): void =>
      act(() => {
        usePresenceStore.setState({ hosts: { d1: { online: true } } } as never);
        useChatStore.setState((s) => ({
          chats: { ...s.chats, c1: { ...s.chats.c1!, screen: over } as never },
        }));
      });
    const press = (r: ReturnType<typeof renderRN>, id: string): void =>
      act(() => findHost(r.root, byTestId(id)).props.onPress());
    const drive = (action: string) => ({
      type: 'patch.screen_control.drive',
      chatId: 'c1',
      action,
    });
    const agent = { driver: 'agent', since: Date.now() - 5_000, action: 'Clicking' };

    it('shows the agent driving with its last action, Take over and Stop', () => {
      const r = renderRN(<StatusHarness />);
      session(agent);
      expect(backgroundCount(r)).toBe('1');
      openSheet(r);
      const row = findHost(r.root, byTestId('status-screen'));
      expect(hasText(row, 'Clicking')).toBe(true);
      press(r, 'status-screen-take-over');
      expect(ws.send).toHaveBeenCalledWith(drive('take-over'));
    });

    it("Stop ends this chat's session, never the host-wide stop", () => {
      const r = renderRN(<StatusHarness />);
      session(agent);
      openSheet(r);
      press(r, 'status-screen-stop');
      expect(ws.send).toHaveBeenCalledWith(drive('stop'));
      expect(apiMocks.stopComputerUse).not.toHaveBeenCalled();
    });

    it('a Stop pressed with no link says it was not sent', () => {
      useUiStore.setState({ errors: [] });
      ws.send.mockImplementationOnce(() => {
        throw new Error('not connected');
      });
      const r = renderRN(<StatusHarness />);
      session(agent);
      openSheet(r);
      press(r, 'status-screen-stop');
      expect(useUiStore.getState().errors).toMatchObject([
        { message: errorCopy.title('notConnected').text },
      ]);
    });

    it('after a take over says You have control and offers Hand back', () => {
      const r = renderRN(<StatusHarness />);
      session({ ...agent, driver: 'user' });
      openSheet(r);
      const row = findHost(r.root, byTestId('status-screen'));
      expect(hasText(row, 'You have control')).toBe(true);
      expect(hasText(row, 'agent paused')).toBe(true);
      expect(queryHost(r.root, byTestId('status-screen-take-over'))).toBeNull();
      press(r, 'status-screen-hand-back');
      expect(ws.send).toHaveBeenCalledWith(drive('hand-back'));
    });

    it('says Waiting for you while a permission is awaited', () => {
      const r = renderRN(<StatusHarness />);
      session({
        ...agent,
        waitingFor: { permission: 'accessibility', label: 'Accessibility', canOpenSettings: true },
      });
      openSheet(r);
      expect(hasText(findHost(r.root, byTestId('status-screen')), 'Waiting for you')).toBe(true);
    });

    it.each([
      ['no session', null],
      ['a host too old to say', undefined],
    ])('has no row with %s', (_name, value) => {
      const r = renderRN(<StatusHarness />);
      session(value);
      expect(queryHost(r.root, byTestId('status-strip'))).toBeNull();
    });

    it('has no row while the host is offline', () => {
      const r = renderRN(<StatusHarness />);
      session(agent);
      act(() => usePresenceStore.setState({ hosts: { d1: { online: false } } } as never));
      expect(queryHost(r.root, byTestId('status-strip'))).toBeNull();
    });
  });
});
