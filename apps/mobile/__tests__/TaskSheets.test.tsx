// components/TaskSheets.tsx + the row actions sheet's "Move to task" (spec/15 §
// Tasks grouping): the sheet that files a chat under a task, and a task's own
// long-press sheet.

import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { ReactTestInstance } from 'react-test-renderer';
import {
  renderRN,
  findHost,
  queryHost,
  findAllHost,
  byTestId,
  byType,
  hasText,
  textOf,
  actSync,
} from './testUtils/render';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { seedSettings } from './testUtils/settingsFixtures';
import { useTasksStore, useChatStore, usePresenceStore, type ChatRow } from '@patch/client';
import { resetOutbox } from './testUtils/outbox';
import { TaskSheets, closeTaskSheet, showTaskSheet as rawShow } from '../src/components/TaskSheets';
import { ChatLongPressSheet, showChatLongPressSheet } from '../src/components/ChatLongPressSheet';

const wsSend = vi.fn();
import '../src/lib/outbox';
vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: wsSend }) }));
vi.mock('../src/api/rest', () => ({ api: {} }));
vi.mock('../src/lib/voiceNote', () => ({ startVoiceNote: vi.fn() }));

type Target = Parameters<typeof rawShow>[0];
const showTaskSheet = (t: Target): void => actSync(() => rawShow(t));
const showChat = (row: ChatRow): void => actSync(() => showChatLongPressSheet(row));

const ops = (): unknown[] => wsSend.mock.calls.map((c) => (c[0] as { op: unknown }).op);

beforeEach(() => {
  actSync(closeTaskSheet);
  resetOutbox();
  usePresenceStore.setState({ connection: 'connected' });
  wsSend.mockReset();
  seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS, experimentalTasks: true } });
  useTasksStore.setState({
    loaded: true,
    loadError: null,
    ticked: {},
    areas: [
      { id: 'home', name: 'Home' },
      { id: 'work', name: 'Work' },
      { id: 'empty', name: 'Patch' },
    ],
    tasks: [
      { id: 'veg', areaId: 'home', name: 'Plan the veg patch', chatIds: ['c1'] },
      { id: 'boiler', areaId: 'home', name: 'Get the boiler serviced', chatIds: [] },
      { id: 'pr', areaId: 'work', name: 'Cadence PR review flow', chatIds: [] },
    ],
  });
});

function close(r: ReturnType<typeof renderRN>): void {
  const backdrop = findAllHost(r.root, byType('Pressable'))[0]!;
  backdrop.props['onPress']();
}

describe('Move to task', () => {
  it('lists open tasks under their area labels, in area order, skipping areas with none', () => {
    const r = renderRN(<TaskSheets />);
    showTaskSheet({ kind: 'move-chat', chatId: 'c2' });
    // re-render picks the store change up
    const texts = findAllHost(r.root, byType('Text')).map((t) => textOf(t));
    expect(texts[0]).toBe('Move to task');
    const at = (l: string): number => texts.indexOf(l);
    expect(at('Home')).toBeLessThan(at('Plan the veg patch'));
    expect(at('Plan the veg patch')).toBeLessThan(at('Get the boiler serviced'));
    expect(at('Get the boiler serviced')).toBeLessThan(at('Work'));
    expect(at('Work')).toBeLessThan(at('Cadence PR review flow'));
    expect(texts).not.toContain('Patch');
    expect(at('New task…')).toBeGreaterThan(at('Cadence PR review flow'));
    close(r);
  });

  it('ticks the task the chat is already in, and offers Take out of task', () => {
    const r = renderRN(<TaskSheets />);
    showTaskSheet({ kind: 'move-chat', chatId: 'c1' });
    const cur = findHost(r.root, byTestId('move-task-veg'));
    expect(cur.props['accessibilityState'].selected).toBe(true);
    expect(findAllHost(cur, byType('Icon')).some((i) => i.props['name'] === 'Check')).toBe(true);
    expect(
      findHost(r.root, byTestId('move-task-boiler')).props['accessibilityState'].selected,
    ).toBe(false);
    expect(queryHost(r.root, byTestId('move-task-out'))).not.toBeNull();
    close(r);
  });

  it('a chat in no task has no Take out of task', () => {
    const r = renderRN(<TaskSheets />);
    showTaskSheet({ kind: 'move-chat', chatId: 'c2' });
    expect(queryHost(r.root, byTestId('move-task-out'))).toBeNull();
    close(r);
  });

  it('picking a task files the chat under it and closes the sheet', async () => {
    const r = renderRN(<TaskSheets />);
    showTaskSheet({ kind: 'move-chat', chatId: 'c2' });
    findHost(r.root, byTestId('move-task-pr')).props['onPress']();
    await vi.waitFor(() =>
      expect(ops()).toEqual([{ kind: 'chat.assign', chatId: 'c2', taskId: 'pr' }]),
    );
    expect(queryHost(r.root, byTestId('task-sheet-title'))).toBeNull();
  });

  it('picking the task it is already in changes nothing', async () => {
    const r = renderRN(<TaskSheets />);
    showTaskSheet({ kind: 'move-chat', chatId: 'c1' });
    findHost(r.root, byTestId('move-task-veg')).props['onPress']();
    await vi.waitFor(() => expect(ops()).toEqual([]));
  });

  it('Take out of task assigns null', async () => {
    const r = renderRN(<TaskSheets />);
    showTaskSheet({ kind: 'move-chat', chatId: 'c1' });
    findHost(r.root, byTestId('move-task-out')).props['onPress']();
    await vi.waitFor(() =>
      expect(ops()).toEqual([{ kind: 'chat.assign', chatId: 'c1', taskId: null }]),
    );
  });

  it('New task… makes the task in the chosen area, then files the chat under it', async () => {
    const r = renderRN(<TaskSheets />);
    showTaskSheet({ kind: 'move-chat', chatId: 'c2' });
    findHost(r.root, byTestId('move-task-new')).props['onPress']();
    findHost(r.root, byTestId('move-task-new-input')).props['onChangeText']('Fix the gate');
    findHost(r.root, byTestId('move-task-new-in-work')).props['onPress']();
    await vi.waitFor(() => expect(ops()).toHaveLength(2));
    const [create, assign] = ops() as { kind: string; id?: string; taskId?: string }[];
    expect(create).toMatchObject({ kind: 'task.create', areaId: 'work', name: 'Fix the gate' });
    expect(assign).toEqual({ kind: 'chat.assign', chatId: 'c2', taskId: create!.id });
  });

  it('New task… with no name yet sends nothing', async () => {
    const r = renderRN(<TaskSheets />);
    showTaskSheet({ kind: 'move-chat', chatId: 'c2' });
    findHost(r.root, byTestId('move-task-new')).props['onPress']();
    expect(
      findHost(r.root, byTestId('move-task-new-in-home')).props['accessibilityState'],
    ).toMatchObject({
      disabled: true,
    });
    await vi.waitFor(() => expect(ops()).toEqual([]));
    close(r);
  });

  it('New task… with no areas says to add one first', () => {
    useTasksStore.setState({ areas: [], tasks: [] });
    const r = renderRN(<TaskSheets />);
    showTaskSheet({ kind: 'move-chat', chatId: 'c2' });
    findHost(r.root, byTestId('move-task-new')).props['onPress']();
    expect(hasText(r.root, 'Add an area first.')).toBe(true);
    close(r);
  });
});

describe("a task's long-press sheet", () => {
  const open = (): ReturnType<typeof renderRN> => {
    const r = renderRN(<TaskSheets />);
    showTaskSheet({ kind: 'task', taskId: 'veg' });
    return r;
  };

  it('offers Rename, Move to area and Delete task, titled with the task', () => {
    const r = open();
    expect(textOf(findHost(r.root, byTestId('task-sheet-title')))).toBe('Plan the veg patch');
    for (const id of ['task-sheet-rename', 'task-sheet-move', 'task-sheet-delete']) {
      expect(findHost(r.root, byTestId(id))).toBeDefined();
    }
    close(r);
  });

  it('Rename sends the new name', async () => {
    const r = open();
    findHost(r.root, byTestId('task-sheet-rename')).props['onPress']();
    findHost(r.root, byTestId('task-rename-input')).props['onChangeText']('Veg beds');
    findHost(r.root, byTestId('task-rename-input')).props['onSubmitEditing']();
    await vi.waitFor(() =>
      expect(ops()).toEqual([{ kind: 'task.rename', id: 'veg', name: 'Veg beds' }]),
    );
  });

  it('Rename to the same name sends nothing', async () => {
    const r = open();
    findHost(r.root, byTestId('task-sheet-rename')).props['onPress']();
    findHost(r.root, byTestId('task-rename-input')).props['onSubmitEditing']();
    await vi.waitFor(() => expect(ops()).toEqual([]));
  });

  it('Rename to nothing sends nothing and keeps the sheet open', async () => {
    const r = open();
    findHost(r.root, byTestId('task-sheet-rename')).props['onPress']();
    findHost(r.root, byTestId('task-rename-input')).props['onChangeText']('   ');
    findHost(r.root, byTestId('task-rename-input')).props['onSubmitEditing']();
    await vi.waitFor(() => expect(ops()).toEqual([]));
    expect(findHost(r.root, byTestId('task-rename-input'))).toBeDefined();
    close(r);
  });

  it('Move to area lists the areas with the current one ticked and sends task.move', async () => {
    const r = open();
    findHost(r.root, byTestId('task-sheet-move')).props['onPress']();
    expect(findHost(r.root, byTestId('task-area-home')).props['accessibilityState'].selected).toBe(
      true,
    );
    findHost(r.root, byTestId('task-area-home')).props['onPress']();
    await vi.waitFor(() => expect(ops()).toEqual([]));
    showTaskSheet({ kind: 'task', taskId: 'veg' });
    findHost(r.root, byTestId('task-sheet-move')).props['onPress']();
    findHost(r.root, byTestId('task-area-work')).props['onPress']();
    await vi.waitFor(() =>
      expect(ops()).toEqual([{ kind: 'task.move', id: 'veg', areaId: 'work' }]),
    );
  });

  it('Delete task sends task.delete', async () => {
    const r = open();
    findHost(r.root, byTestId('task-sheet-delete')).props['onPress']();
    await vi.waitFor(() => expect(ops()).toEqual([{ kind: 'task.delete', id: 'veg' }]));
  });

  it('a task that has gone leaves an empty sheet rather than a wrong one', () => {
    useTasksStore.setState({ tasks: [] });
    const r = open();
    expect(textOf(findHost(r.root, byTestId('task-sheet-title')))).toBe('Task');
    expect(queryHost(r.root, byTestId('task-sheet-delete'))).toBeNull();
    close(r);
  });
});

describe("an area's long-press sheet", () => {
  it('Rename and Delete area send area ops', async () => {
    const r = renderRN(<TaskSheets />);
    showTaskSheet({ kind: 'area', areaId: 'work' });
    findHost(r.root, byTestId('area-sheet-rename')).props['onPress']();
    findHost(r.root, byTestId('area-rename-input')).props['onChangeText']('Job');
    findHost(r.root, byTestId('area-rename-input')).props['onSubmitEditing']();
    showTaskSheet({ kind: 'area', areaId: 'work' });
    findHost(r.root, byTestId('area-sheet-delete')).props['onPress']();
    await vi.waitFor(() =>
      expect(ops()).toEqual([
        { kind: 'area.rename', id: 'work', name: 'Job' },
        { kind: 'area.delete', id: 'work' },
      ]),
    );
  });

  it('an area that has gone leaves an empty sheet', () => {
    useTasksStore.setState({ areas: [] });
    const r = renderRN(<TaskSheets />);
    showTaskSheet({ kind: 'area', areaId: 'work' });
    expect(queryHost(r.root, byTestId('area-sheet-delete'))).toBeNull();
    close(r);
  });
});

describe('the row actions sheet', () => {
  const chat = (): ChatRow =>
    ({
      chatId: 'c1',
      name: 'July Seasonal Food',
      folder: 'home',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 0,
      readSeq: 0,
      preview: null,
      pendingPermissions: [],
      lastSeq: 0,
      lastMessageSeq: 0,
      snoozedUntil: null,
    }) as unknown as ChatRow;

  beforeEach(() => {
    useChatStore.getState()._reset();
    useChatStore.getState().hydrate([chat()]);
  });

  const labels = (r: ReturnType<typeof renderRN>): string[] =>
    findAllHost(r.root, byType('Text')).map((t) => textOf(t));

  it('gains Move to task while Tasks is on, which opens the Move to task sheet', () => {
    const r = renderRN(
      <>
        <ChatLongPressSheet />
        <TaskSheets />
      </>,
    );
    showChat(chat());
    expect(labels(r)).toContain('Move to task');
    const item = findAllHost(r.root, byType('Pressable')).find(
      (p) => findAllHost(p, byType('Pressable')).length === 1 && hasText(p, 'Move to task'),
    ) as ReactTestInstance;
    item.props['onPress']();
    expect(textOf(findHost(r.root, byTestId('task-sheet-title')))).toBe('Move to task');
    expect(findHost(r.root, byTestId('move-task-veg')).props['accessibilityState'].selected).toBe(
      true,
    );
    close(r);
  });

  it('has no Move to task with Tasks off', () => {
    seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS, experimentalTasks: false } });
    const r = renderRN(<ChatLongPressSheet />);
    showChat(chat());
    expect(labels(r)).not.toContain('Move to task');
  });
});
