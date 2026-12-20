// stores/tasksStore.ts — the server-owned areas and tasks mirrored from
// `tasks.state` (spec/04 § Tasks), and the five-second tick hold (undo).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { TasksStateEvent } from '@patch/wire';
import {
  TICK_UNDO_MS,
  __resetTasksTimers,
  newTaskId,
  useTasksStore,
} from '../src/stores/tasksStore';
import { useUiStore } from '../src/stores/uiStore';

const send = vi.fn();
let sendImpl: (e: unknown) => void = send;
vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: (e: unknown) => sendImpl(e) }) }));

function state(over: Partial<TasksStateEvent> = {}): TasksStateEvent {
  return {
    type: 'tasks.state',
    areas: [{ id: 'a1', name: 'Home' }],
    tasks: [
      { id: 't1', areaId: 'a1', name: 'Plan the veg patch', chatIds: ['c1'] },
      { id: 't2', areaId: 'a1', name: 'Boiler', chatIds: [] },
    ],
    ...over,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  send.mockReset();
  sendImpl = send;
  __resetTasksTimers();
  useTasksStore.setState({ areas: [], tasks: [], loadError: null, loaded: false, ticked: {} });
  useUiStore.setState({ errors: [] });
});
afterEach(() => vi.useRealTimers());

describe('tasks.state', () => {
  it('is not loaded until the server has said', () => {
    expect(useTasksStore.getState().loaded).toBe(false);
  });

  it('replaces the whole list and marks it loaded', () => {
    useTasksStore.getState().applyState(state());
    const s = useTasksStore.getState();
    expect(s.loaded).toBe(true);
    expect(s.areas.map((a) => a.name)).toEqual(['Home']);
    expect(s.tasks.map((t) => t.id)).toEqual(['t1', 't2']);
    expect(s.loadError).toBeNull();
  });

  it('carries the server’s load error', () => {
    useTasksStore.getState().applyState(state({ areas: [], tasks: [], loadError: 'bad json' }));
    expect(useTasksStore.getState().loadError).toBe('bad json');
  });
});

describe('ops', () => {
  it('sends a tasks.op frame and applies nothing locally', () => {
    useTasksStore.getState().send({ kind: 'area.create', id: 'a9', name: 'Work' });
    expect(send).toHaveBeenCalledWith({
      type: 'tasks.op',
      op: { kind: 'area.create', id: 'a9', name: 'Work' },
    });
    expect(useTasksStore.getState().areas).toEqual([]);
  });

  it('says so when the socket is not open', () => {
    sendImpl = () => {
      throw new Error('Connection: not connected');
    };
    useTasksStore.getState().send({ kind: 'task.delete', id: 't1' });
    expect(useUiStore.getState().errors[0]?.message).toBe('Save failed');
  });

  it('makes distinct ids for areas and tasks', () => {
    const a = newTaskId('area');
    const b = newTaskId('area');
    expect(a).not.toBe(b);
    expect(a.startsWith('area-')).toBe(true);
    expect(newTaskId('task').startsWith('task-')).toBe(true);
  });
});

describe('tick and undo', () => {
  beforeEach(() => useTasksStore.getState().applyState(state()));

  it('holds the tick for five seconds, then sends task.complete', () => {
    useTasksStore.getState().tick('t1');
    expect(useTasksStore.getState().ticked['t1']).toBe(true);
    vi.advanceTimersByTime(TICK_UNDO_MS - 1);
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(send).toHaveBeenCalledWith({
      type: 'tasks.op',
      op: { kind: 'task.complete', id: 't1' },
    });
  });

  it('is five seconds, as the spec says', () => {
    expect(TICK_UNDO_MS).toBe(5000);
  });

  it('Undo cancels it: nothing is sent, ever', () => {
    useTasksStore.getState().tick('t1');
    vi.advanceTimersByTime(3000);
    useTasksStore.getState().undo('t1');
    expect(useTasksStore.getState().ticked['t1']).toBeUndefined();
    vi.advanceTimersByTime(10_000);
    expect(send).not.toHaveBeenCalled();
  });

  it('a second tick while held does not restart the clock or send twice', () => {
    useTasksStore.getState().tick('t1');
    vi.advanceTimersByTime(3000);
    useTasksStore.getState().tick('t1');
    vi.advanceTimersByTime(2000);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('undoing something not ticked is a no-op', () => {
    useTasksStore.getState().undo('t2');
    expect(useTasksStore.getState().ticked).toEqual({});
  });

  it('holds on in the store, so it survives leaving the tab (no component owns the timer)', () => {
    useTasksStore.getState().tick('t1');
    // Nothing is mounted at all; the completion still goes out.
    vi.advanceTimersByTime(TICK_UNDO_MS);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('ticks are independent', () => {
    useTasksStore.getState().tick('t1');
    vi.advanceTimersByTime(2000);
    useTasksStore.getState().tick('t2');
    useTasksStore.getState().undo('t1');
    vi.advanceTimersByTime(TICK_UNDO_MS);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      type: 'tasks.op',
      op: { kind: 'task.complete', id: 't2' },
    });
  });

  it('a task completed elsewhere drops its pending tick: no second complete', () => {
    useTasksStore.getState().tick('t1');
    useTasksStore
      .getState()
      .applyState(state({ tasks: [{ id: 't2', areaId: 'a1', name: 'Boiler', chatIds: [] }] }));
    expect(useTasksStore.getState().ticked['t1']).toBeUndefined();
    vi.advanceTimersByTime(TICK_UNDO_MS * 2);
    expect(send).not.toHaveBeenCalled();
  });

  it('a state that still lists the task leaves the tick held', () => {
    useTasksStore.getState().tick('t1');
    useTasksStore.getState().applyState(state());
    expect(useTasksStore.getState().ticked['t1']).toBe(true);
  });
});

describe('a tick that does not land', () => {
  it('is unticked when the complete cannot be sent', () => {
    useTasksStore.getState().applyState(state());
    useTasksStore.getState().tick('t1');
    sendImpl = () => {
      throw new Error('socket closed');
    };
    vi.advanceTimersByTime(TICK_UNDO_MS);
    expect(useTasksStore.getState().ticked).toEqual({});
    expect(useUiStore.getState().errors.length).toBe(1);
  });

  it('a sent tick the server refuses is unticked; one still in its window stays', () => {
    useTasksStore.getState().applyState(state());
    useTasksStore.getState().tick('t1');
    vi.advanceTimersByTime(TICK_UNDO_MS);
    useTasksStore.getState().tick('t2');
    useTasksStore.getState().serverRefused();
    expect(useTasksStore.getState().ticked).toEqual({ t2: true });
  });

  it('a load error drops every tick and sends nothing', () => {
    useTasksStore.getState().applyState(state());
    useTasksStore.getState().tick('t1');
    useTasksStore.getState().applyState(state({ loadError: 'bad json' }));
    expect(useTasksStore.getState().ticked).toEqual({});
    vi.advanceTimersByTime(TICK_UNDO_MS);
    expect(send).not.toHaveBeenCalled();
  });
});
