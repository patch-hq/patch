// The open reports (spec/01 § Reports): `reports.state` is the server's whole say; Done takes a
// card off screen at once and keeps it off until the server drops it, or puts it back if refused.

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReportView } from '@patch/wire';
import { api, registerReportEvents, useReportsStore, visibleReports } from '../src/index.js';
import { harness } from './connection/support.js';

const r = (id: string, chatId: string, createdAt: number): ReportView => ({
  id,
  chatId,
  title: `T ${id}`,
  body: 'b',
  createdAt,
});

afterEach(() => {
  vi.restoreAllMocks();
  useReportsStore.getState()._reset();
});

describe('reports store', () => {
  it('takes reports.state off the connection, clearing a load error the next one lacks', () => {
    const h = harness();
    registerReportEvents(h.conn);
    const socket = h.greeted();
    expect(useReportsStore.getState().loaded).toBe(false);
    socket.receive({ type: 'reports.state', open: [r('a', 'c1', 1)], loadError: 'bad' });
    expect(useReportsStore.getState()).toMatchObject({ loaded: true, loadError: 'bad' });
    socket.receive({ type: 'reports.state', open: [] });
    expect(useReportsStore.getState()).toMatchObject({ open: [], loadError: null });
  });

  it('holds what reports.state says, with its load error', () => {
    useReportsStore.getState().apply({
      type: 'reports.state',
      open: [r('a', 'c1', 2)],
      loadError: 'Could not read x.json',
    });
    const s = useReportsStore.getState();
    expect(s.loaded).toBe(true);
    expect(s.open.map((x) => x.id)).toEqual(['a']);
    expect(s.loadError).toBe('Could not read x.json');
  });

  it('Done hides it at once and keeps it hidden until the server drops it', async () => {
    vi.spyOn(api, 'markReportDone').mockResolvedValue({ ...r('a', 'c1', 2), doneAt: 9 });
    useReportsStore.getState().apply({ type: 'reports.state', open: [r('a', 'c1', 2)] });
    const done = useReportsStore.getState().markDone('a');
    expect(visibleReports(useReportsStore.getState())).toEqual([]);
    await done;
    // The answer beat the broadcast: still hidden.
    expect(visibleReports(useReportsStore.getState())).toEqual([]);
    useReportsStore.getState().apply({ type: 'reports.state', open: [] });
    expect(useReportsStore.getState().leaving).toEqual({});
  });

  it('a refused Done puts the card back and says why', async () => {
    vi.spyOn(api, 'markReportDone').mockRejectedValue(new Error('server said no'));
    useReportsStore.getState().apply({ type: 'reports.state', open: [r('a', 'c1', 2)] });
    await expect(useReportsStore.getState().markDone('a')).rejects.toThrow('server said no');
    expect(visibleReports(useReportsStore.getState()).map((x) => x.id)).toEqual(['a']);
  });

  it('Done on a chat takes all its reports, asking nothing when it has none', async () => {
    const ask = vi.spyOn(api, 'markChatReportsDone').mockResolvedValue({ done: ['a', 'b'] });
    useReportsStore
      .getState()
      .apply({ type: 'reports.state', open: [r('b', 'c1', 3), r('a', 'c1', 2), r('z', 'c2', 1)] });
    await useReportsStore.getState().markChatDone('c1');
    expect(visibleReports(useReportsStore.getState()).map((x) => x.id)).toEqual(['z']);
    await useReportsStore.getState().markChatDone('c3');
    expect(ask.mock.calls).toEqual([['c1']]);
    ask.mockRejectedValueOnce(new Error('no'));
    await expect(useReportsStore.getState().markChatDone('c2')).rejects.toThrow('no');
    expect(visibleReports(useReportsStore.getState()).map((x) => x.id)).toEqual(['z']);
  });
});
