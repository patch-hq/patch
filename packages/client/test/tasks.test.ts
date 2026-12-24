import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TasksStateEvent } from '@patch/wire';
import {
  hostRefused,
  newTaskId,
  registerTaskEvents,
  sendTaskOp,
  taskOfChat,
  TASK_UNDO_MS,
  useTasksStore,
} from '../src/index.js';
import { harness } from './connection/support.js';
import { changeFrames, outbox, usePresenceStore } from '../src/index.js';
import { wire } from './memory.js';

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
  usePresenceStore.setState({ connection: 'connected', hostOnline: true });
  changeFrames.takesChanges(true);
  tasks()._reset();
});
afterEach(() => {
  for (const e of outbox.list()) outbox.discard(e.kind === 'change' ? e.lane : e.chatId, e.localId);
  vi.useRealTimers();
});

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

it('makes an op a change: sent as a frame under an id, applying nothing locally, and held while the link is down', async () => {
  const flush = () => vi.advanceTimersByTimeAsync(0);
  sendTaskOp({ kind: 'area.create', id: 'a9', name: 'Work' });
  await flush();
  expect(wire.sent).toMatchObject([
    {
      type: 'change',
      event: { type: 'tasks.op', op: { kind: 'area.create', id: 'a9', name: 'Work' } },
    },
  ]);
  expect(tasks().areas).toEqual([]);
  expect(newTaskId('area')).not.toBe(newTaskId('area'));
});

it('holds an op made while the link is down, and sends it when the link is back', async () => {
  usePresenceStore.setState({ connection: 'offline' });
  sendTaskOp({ kind: 'task.delete', id: 't1' });
  await vi.advanceTimersByTimeAsync(0);
  expect(wire.sent).toEqual([]);
  expect(outbox.list()).toHaveLength(1);
  usePresenceStore.setState({ connection: 'connected' });
  outbox.reconnected();
  await vi.advanceTimersByTimeAsync(0);
  expect(wire.sent).toMatchObject([{ type: 'change', event: { op: { kind: 'task.delete' } } }]);
});

it('holds a tick for the undo window, sends it once, and lets undo cancel it for good', async () => {
  tasks().apply(state(['t1', 't2']));
  tasks().tick('t1');
  tasks().tick('t1');
  tasks().tick('ghost');
  vi.advanceTimersByTime(2000);
  tasks().tick('t2');
  tasks().undo('t2');
  tasks().undo('t2');
  await vi.advanceTimersByTimeAsync(TASK_UNDO_MS - 2001);
  expect(wire.sent).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(wire.sent).toMatchObject([{ type: 'change', event: complete('t1') }]);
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

it('unticks a sent tick the server refuses, but not one still in its window', async () => {
  const h = harness();
  registerTaskEvents(h.conn);
  tasks().apply(state(['t2', 't3']));
  tasks().tick('t2');
  await vi.advanceTimersByTimeAsync(TASK_UNDO_MS);
  tasks().tick('t3');
  hostRefused.emit();
  expect(Object.keys(tasks().pending)).toEqual(['t3']);
  hostRefused.emit();
  tasks()._reset();
  await vi.advanceTimersByTimeAsync(TASK_UNDO_MS);
  expect(wire.sent).toMatchObject([{ type: 'change', event: complete('t2') }]);
});

it('keeps a sent tick while its change is held or not sent, and unticks it when the change is discarded', async () => {
  tasks().apply(state(['t1']));
  usePresenceStore.setState({ connection: 'offline' });
  tasks().tick('t1');
  await vi.advanceTimersByTimeAsync(TASK_UNDO_MS);
  const [entry] = outbox.list();
  expect(entry).toBeDefined();
  expect(Object.keys(tasks().pending)).toEqual(['t1']);
  // Not sent (refused): the row still reads ticked, beside the note that says so.
  changeFrames.takesChanges(true);
  outbox.discard('tasks', entry!.localId);
  await vi.advanceTimersByTimeAsync(0);
  expect(tasks().pending).toEqual({});
});

it('leaves another sent tick ticked when one is discarded', async () => {
  tasks().apply(state(['t1', 't2']));
  usePresenceStore.setState({ connection: 'offline' });
  tasks().tick('t1');
  tasks().tick('t2');
  await vi.advanceTimersByTimeAsync(TASK_UNDO_MS);
  const first = outbox
    .list()
    .find((e) => e.kind === 'change' && (e.body as { id: string }).id === 't1')!;
  outbox.discard('tasks', first.localId);
  await vi.advanceTimersByTimeAsync(0);
  expect(Object.keys(tasks().pending)).toEqual(['t2']);
});
