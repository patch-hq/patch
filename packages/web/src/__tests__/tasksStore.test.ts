// tasksStore — spec/04 § Tasks, spec/14 § Tasks view. The list is the
// server's (`tasks.state`); the one local thing is the five-second tick.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { TasksStateEvent, WireEvent } from '@patch/wire';
import type { Connection } from '@patch/client';
import { setActiveWs } from '../api/ws.js';
import { useTasksStore, TASK_UNDO_MS } from '../stores/tasksStore.js';
import { useUiStore } from '../stores/uiStore.js';

const sent: WireEvent[] = [];

function state(taskIds: string[], loadError?: string): TasksStateEvent {
  return {
    type: 'tasks.state',
    areas: [{ id: 'a1', name: 'Home' }],
    tasks: taskIds.map((id) => ({ id, areaId: 'a1', name: id, chatIds: [] })),
    ...(loadError !== undefined ? { loadError } : {}),
  };
}

describe('tasksStore', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sent.length = 0;
    useTasksStore.getState()._reset();
    setActiveWs({ send: (e: WireEvent) => sent.push(e) } as unknown as Connection);
  });
  afterEach(() => {
    vi.useRealTimers();
    setActiveWs(null);
  });

  it('holds the whole list from tasks.state, and a load error', () => {
    useTasksStore.getState().apply(state(['t1', 't2'], 'unreadable'));
    const s = useTasksStore.getState();
    expect(s.tasks.map((t) => t.id)).toEqual(['t1', 't2']);
    expect(s.areas).toEqual([{ id: 'a1', name: 'Home' }]);
    expect(s.loadError).toBe('unreadable');
    expect(s.loaded).toBe(true);
    useTasksStore.getState().apply(state(['t1']));
    expect(useTasksStore.getState().loadError).toBeNull();
  });

  it('ticking sends nothing until the undo window passes, then task.complete', () => {
    useTasksStore.getState().apply(state(['t1']));
    useTasksStore.getState().tick('t1');
    expect(useTasksStore.getState().pending['t1']?.sentAt).toBeNull();
    vi.advanceTimersByTime(TASK_UNDO_MS - 1);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(sent).toEqual([{ type: 'tasks.op', op: { kind: 'task.complete', id: 't1' } }]);
    expect(useTasksStore.getState().pending['t1']?.sentAt).not.toBeNull();
  });

  it('undo inside the window cancels the complete for good', () => {
    useTasksStore.getState().apply(state(['t1']));
    useTasksStore.getState().tick('t1');
    vi.advanceTimersByTime(3000);
    useTasksStore.getState().undo('t1');
    expect(useTasksStore.getState().pending).toEqual({});
    vi.advanceTimersByTime(10_000);
    expect(sent).toEqual([]);
  });

  it('a second tick on the same task does not send twice, and two ticks run on their own clocks', () => {
    useTasksStore.getState().apply(state(['t1', 't2']));
    useTasksStore.getState().tick('t1');
    useTasksStore.getState().tick('t1');
    vi.advanceTimersByTime(2000);
    useTasksStore.getState().tick('t2');
    vi.advanceTimersByTime(3000);
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(2000);
    expect(sent.map((e) => (e as { op: { id: string } }).op.id)).toEqual(['t1', 't2']);
  });

  it('a tick outlives the store being re-fed (navigation) and ends when the task leaves the list', () => {
    useTasksStore.getState().apply(state(['t1', 't2']));
    useTasksStore.getState().tick('t1');
    useTasksStore.getState().tick('t2');
    useTasksStore.getState().apply(state(['t1', 't2']));
    expect(Object.keys(useTasksStore.getState().pending).sort()).toEqual(['t1', 't2']);
    // t2 is deleted elsewhere: nothing to complete.
    useTasksStore.getState().apply(state(['t1']));
    vi.advanceTimersByTime(TASK_UNDO_MS);
    expect(sent).toEqual([{ type: 'tasks.op', op: { kind: 'task.complete', id: 't1' } }]);
  });

  it('with no connection the tick is undone and the failure is shown, not swallowed', () => {
    setActiveWs(null);
    const pushError = vi.spyOn(useUiStore.getState(), 'pushError');
    useTasksStore.getState().apply(state(['t1']));
    useTasksStore.getState().tick('t1');
    vi.advanceTimersByTime(TASK_UNDO_MS);
    expect(pushError).toHaveBeenCalled();
    expect(useTasksStore.getState().pending).toEqual({});
  });

  it('ticking a task that is not open does nothing', () => {
    useTasksStore.getState().tick('ghost');
    expect(useTasksStore.getState().pending).toEqual({});
  });

  it('remembers which task a draft was started from, and forgets it on clear', () => {
    useTasksStore.getState().setDraftTask('d1', 't1');
    expect(JSON.parse(localStorage.getItem('patch.newchat.task') ?? '{}')).toEqual({ d1: 't1' });
    useTasksStore.getState().setDraftTask('d1', null);
    expect(useTasksStore.getState().draftTask).toEqual({});
  });

  it('a sent tick the server refuses is unticked, so the task is not stuck', () => {
    useTasksStore.getState().apply(state(['t1', 't2']));
    useTasksStore.getState().tick('t1');
    vi.advanceTimersByTime(TASK_UNDO_MS);
    useTasksStore.getState().tick('t2');
    useTasksStore.getState().serverRefused();
    // t1 had gone out and was refused; t2 is still in its undo window and stays.
    expect(Object.keys(useTasksStore.getState().pending)).toEqual(['t2']);
  });

  it('a load error drops every tick: the server refuses all ops then', () => {
    useTasksStore.getState().apply(state(['t1']));
    useTasksStore.getState().tick('t1');
    useTasksStore.getState().apply(state(['t1'], 'unreadable'));
    expect(useTasksStore.getState().pending).toEqual({});
    vi.advanceTimersByTime(TASK_UNDO_MS);
    expect(sent).toEqual([]);
  });
});
