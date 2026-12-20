// The batch is server-owned; this store is a thin poll of GET /api/batch plus the local "start picker open" flag.

import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  api,
  configureClient,
  useBatchStore,
  usePreferencesStore,
  useBatchView,
  type BatchResponse,
} from '../../src/index.js';
import { platformBase } from '../memory.js';
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const getBatch = vi.spyOn(api, 'getBatch');
const startBatch = vi.spyOn(api, 'startBatch');
const removeBatchMember = vi.spyOn(api, 'removeBatchMember');
const checkInBatchNow = vi.spyOn(api, 'checkInBatchNow');
const endBatch = vi.spyOn(api, 'endBatch');
const markBatchOpened = vi.spyOn(api, 'markBatchOpened');

function running(over: Partial<NonNullable<BatchResponse['batch']>> = {}): BatchResponse {
  return {
    batch: {
      id: 'b1',
      startedAt: 1000,
      checkIn: { type: 'time', minutes: 20 },
      checkInAt: 1000 + 20 * 60_000,
      members: [],
      checkedIn: false,
      openedMemberIds: [],
      ...over,
    },
    carryover: [],
  };
}

beforeEach(() => {
  configureClient(platformBase);
  vi.clearAllMocks();
  useBatchStore.getState()._reset();
});

describe('batchStore', () => {
  it('starts with no batch and not yet loaded', () => {
    expect(useBatchStore.getState().batch).toBeNull();
    expect(useBatchStore.getState().loaded).toBe(false);
  });

  it('every change applies the server’s answer', async () => {
    const s = useBatchStore.getState();
    getBatch.mockResolvedValueOnce(running({ members: ['c1'] }));
    await s.refresh();
    expect(useBatchStore.getState().batch?.members).toEqual(['c1']);
    expect(useBatchStore.getState().loaded).toBe(true);

    startBatch.mockResolvedValueOnce(running());
    await s.start({ type: 'time', minutes: 20 });
    expect(startBatch).toHaveBeenCalledWith({ type: 'time', minutes: 20 });
    expect(useBatchStore.getState().batch?.checkIn).toEqual({ type: 'time', minutes: 20 });

    removeBatchMember.mockResolvedValueOnce(running({ members: [] }));
    await s.removeMember('c1');
    expect(removeBatchMember).toHaveBeenCalledWith('c1');
    expect(useBatchStore.getState().batch?.members).toEqual([]);

    checkInBatchNow.mockResolvedValueOnce(running({ checkedIn: true }));
    await s.checkInNow();
    expect(useBatchStore.getState().batch?.checkedIn).toBe(true);

    markBatchOpened.mockResolvedValueOnce(running({ openedMemberIds: ['c1'] }));
    await s.markOpened('c1');
    expect(markBatchOpened).toHaveBeenCalledWith('c1');

    endBatch.mockResolvedValueOnce({ batch: null, carryover: [] });
    await s.end();
    expect(useBatchStore.getState().batch).toBeNull();
  });

  it('a batch ending hands back the normal list, not the start picker', async () => {
    useBatchStore.setState({ batch: running().batch, mode: 'batch', loaded: true });
    getBatch.mockResolvedValueOnce({ batch: null, carryover: [] });
    await useBatchStore.getState().refresh();
    expect(useBatchStore.getState().mode).toBe('regular');
  });

  it('the start picker is a local flag', () => {
    useBatchStore.getState().setMode('batch');
    expect(useBatchStore.getState().mode).toBe('batch');
  });

  it('a slow poll that started before a change does not overwrite the change when it lands', async () => {
    let resolvePoll!: (r: BatchResponse) => void;
    getBatch.mockReturnValueOnce(new Promise((res) => (resolvePoll = res)));
    removeBatchMember.mockResolvedValueOnce(running({ members: [] }));

    const poll = useBatchStore.getState().refresh();
    await useBatchStore.getState().removeMember('c1');
    expect(useBatchStore.getState().batch?.members).toEqual([]);

    // The poll was answered from before the removal: it still lists c1.
    resolvePoll(running({ members: ['c1'] }));
    await poll;
    expect(useBatchStore.getState().batch?.members).toEqual([]);
  });

  it('a poll that nothing overtook still lands', async () => {
    getBatch.mockResolvedValueOnce(running({ checkedIn: true }));
    await useBatchStore.getState().refresh();
    expect(useBatchStore.getState().batch?.checkedIn).toBe(true);
  });
});

describe('useBatchView', () => {
  function view(): { running: boolean; shown: boolean } {
    let seen!: { running: boolean; shown: boolean };
    const Probe = (): null => {
      seen = useBatchView();
      return null;
    };
    act(() => {
      create(createElement(Probe));
    });
    return seen;
  }

  it('shows a running batch, and the picker only while it is open, only with the feature on', () => {
    const on = (experimentalBatch: boolean): void =>
      usePreferencesStore.setState({
        preferences: { ...DEFAULT_SHARED_SETTINGS, experimentalBatch },
      });
    on(false);
    useBatchStore.setState({ batch: running().batch, mode: 'batch' });
    expect(view()).toEqual({ running: false, shown: false });
    on(true);
    expect(view()).toEqual({ running: true, shown: true });
    useBatchStore.setState({ batch: null, mode: 'batch' });
    expect(view()).toEqual({ running: false, shown: true });
    useBatchStore.setState({ mode: 'regular' });
    expect(view()).toEqual({ running: false, shown: false });
  });
});
