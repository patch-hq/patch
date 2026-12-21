import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TasksStateEvent } from '@patch/wire';
import {
  hostRefused,
  NOT_CONNECTED_MESSAGE,
  newTaskId,
  registerTaskEvents,
  sendTaskOp,
  taskOfChat,
  TASK_UNDO_MS,
  useTasksStore,
} from '../src/index.js';
import { harness } from './connection/support.js';
import { toasts, wire } from './memory.js';

const tasks = () => useTasksStore.getState();
const complete = (id: string) => ({ type: 'tasks.op', op: { kind: 'task.complete', id } });
const state = (ids: string[], loadError?: string): TasksStateEvent => ({
  type: 'tasks.state',
  areas: [{ id: 'a1', name: 'Home' }],
  tasks: ids.map((id) => ({ id, areaId: 'a1', name: id, chatIds: id === 't1' ? ['c1'] : [] })),
  ...(loadError !== undefined ? { loadError } : {}),
});

beforeEach(() => {
  vi.useFakeTimers();
  tasks()._reset();
});
afterEach(() => vi.useRealTimers());

it('holds the server’s whole say from tasks.state, and which task a chat is filed under', () => {
  const h = harness();
  registerTaskEvents(h.conn);
  const socket = h.greeted();
  expect(tasks().loaded).toBe(false);
  socket.receive(state(['t1', 't2'], 'unreadable'));
  expect(tasks()).toMatchObject({ loadError: 'unreadable', loaded: true });
  expect(tasks().tasks.map((t) => t.id)).toEqual(['t1', 't2']);
  socket.receive(state(['t1']));
  expect(tasks().loadError).toBeNull();
  expect(taskOfChat(tasks().tasks, 'c1')?.id).toBe('t1');
  expect(taskOfChat(tasks().tasks, 'none')).toBeUndefined();
});

it('sends an op as a frame, applying nothing locally, and says so when it cannot', () => {
  expect(sendTaskOp({ kind: 'area.create', id: 'a9', name: 'Work' })).toBe(true);
  expect(wire.sent).toEqual([
    { type: 'tasks.op', op: { kind: 'area.create', id: 'a9', name: 'Work' } },
  ]);
  expect(tasks().areas).toEqual([]);
  wire.down = true;
  expect(sendTaskOp({ kind: 'task.delete', id: 't1' })).toBe(false);
  expect(toasts.errors[0]?.opts?.detail).toBe(NOT_CONNECTED_MESSAGE);
  expect(newTaskId('area')).not.toBe(newTaskId('area'));
});

it('holds a tick for the undo window, sends it once, and lets undo cancel it for good', () => {
  tasks().apply(state(['t1', 't2']));
  tasks().tick('t1');
  tasks().tick('t1');
  tasks().tick('ghost');
  vi.advanceTimersByTime(2000);
  tasks().tick('t2');
  tasks().undo('t2');
  tasks().undo('t2');
  vi.advanceTimersByTime(TASK_UNDO_MS - 2001);
  expect(wire.sent).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(wire.sent).toEqual([complete('t1')]);
  expect(Object.keys(tasks().pending)).toEqual(['t1']);
  tasks().undo('t1');
  expect(Object.keys(tasks().pending)).toEqual(['t1']);
});

it('keeps a tick when the list is sent again, and drops it when its task leaves or the file is unreadable', () => {
  tasks().apply(state(['t1', 't2', 't3']));
  for (const id of ['t1', 't2', 't3']) tasks().tick(id);
  tasks().apply(state(['t1', 't2', 't3']));
  expect(Object.keys(tasks().pending)).toEqual(['t1', 't2', 't3']);
  tasks().apply(state(['t1', 't2']));
  tasks().apply(state(['t1', 't2'], 'bad json'));
  expect(tasks().pending).toEqual({});
  vi.advanceTimersByTime(TASK_UNDO_MS);
  expect(wire.sent).toEqual([]);
});

it('unticks a tick that cannot be sent, and a sent one the server refuses, but not one still in its window', () => {
  const h = harness();
  registerTaskEvents(h.conn);
  tasks().apply(state(['t1', 't2', 't3']));
  tasks().tick('t1');
  wire.down = true;
  vi.advanceTimersByTime(TASK_UNDO_MS);
  expect(tasks().pending).toEqual({});
  expect(toasts.errors).toHaveLength(1);
  wire.down = false;
  tasks().tick('t2');
  vi.advanceTimersByTime(TASK_UNDO_MS);
  tasks().tick('t3');
  hostRefused.emit();
  expect(Object.keys(tasks().pending)).toEqual(['t3']);
  hostRefused.emit();
  tasks()._reset();
  vi.advanceTimersByTime(TASK_UNDO_MS);
  expect(wire.sent).toEqual([complete('t2')]);
});
