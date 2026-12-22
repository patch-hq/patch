// What the phone keeps for a person who is offline: held job changes laid over the device copy, the copy
// brought up to date when the server takes a change, last-known host lines, and the hook check waiting for
// the link rather than failing for want of one.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  clearDeviceCopies,
  jobsCopy,
  outbox,
  padCopy,
  sinceLabel,
  submitChange,
  usePresenceStore,
} from '@patch/client';
import type { ChangeEntry } from '@patch/outbox';
import { withChanges } from '../src/lib/useJobs';
import '../src/lib/refreshOnDelivery';
import { hostSubtitle } from '../src/lib/hostLabels';
import { mockClientApi } from './testUtils/mockClientApi';
import { resetOutbox } from './testUtils/outbox';
import { reportHost, resetHosts, seedSettings } from './testUtils/settingsFixtures';

const change = (name: string, body: object, at: number, lane = 'j1'): ChangeEntry =>
  ({ kind: 'change', name, lane, body, at, localId: `${name}-${at}`, attempts: 0 }) as ChangeEntry;

describe('withChanges', () => {
  const rows = [
    { id: 'j1', name: 'Digest', enabled: true },
    { id: 'j2', name: 'Backup', enabled: true },
  ];

  it('returns the same rows when nothing is held', () => {
    expect(withChanges(rows, [])).toBe(rows);
  });

  it('lays each held patch over its job, in the order they were made', () => {
    const out = withChanges(rows, [
      change('job.patch', { id: 'j1', body: { enabled: false, name: 'A' } }, 2),
      change('job.patch', { id: 'j1', body: { name: 'B' } }, 3),
    ]);
    expect(out[0]).toMatchObject({ id: 'j1', enabled: false, name: 'B' });
    expect(out[1]).toBe(rows[1]);
  });

  it('adds a job created on the device that the server does not have yet', () => {
    const out = withChanges(rows, [change('job.create', { id: 'j9', body: { name: 'New' } }, 1)]);
    expect(out.map((r) => r['id'])).toEqual(['j1', 'j2', 'j9']);
  });

  it('keeps rows that carry no id', () => {
    const odd = [{ jobId: 'x' }, { jobId: 'y' }];
    expect(withChanges(odd, [change('job.patch', { id: 'j1', body: {} }, 1)])).toHaveLength(3);
  });
});

describe('a change the server has taken', () => {
  beforeEach(() => {
    seedSettings();
    resetOutbox();
    clearDeviceCopies();
    usePresenceStore.setState({ connection: 'connected' });
  });

  it('lays a job change into the copy before asking again, so the screen does not step back', async () => {
    const listJobs = vi.fn(() => new Promise(() => {}));
    mockClientApi({ listJobs, patchJob: vi.fn().mockResolvedValue({}) });
    jobsCopy().set({ jobs: [{ id: 'j1', enabled: true }] } as never);
    await submitChange('job.patch', { id: 'j1', body: { enabled: false } });
    await vi.waitFor(() => expect(outbox.list()).toHaveLength(0));
    expect(jobsCopy().use.getState().value?.jobs[0]).toMatchObject({ enabled: false });
    await vi.waitFor(() => expect(listJobs).toHaveBeenCalled());
  });

  it('lays a Pad rename into the copy', async () => {
    const getPad = vi.fn(() => new Promise(() => {}));
    mockClientApi({
      getPad,
      patchPad: vi.fn().mockResolvedValue({}),
      listPads: vi.fn().mockResolvedValue({ pads: [] }),
    });
    padCopy('p1').set({ id: 'p1', name: 'Home' } as never);
    await submitChange('pad.patch', { id: 'p1', name: 'Renamed' });
    await vi.waitFor(() => expect(outbox.list()).toHaveLength(0));
    expect(padCopy('p1').use.getState().value?.name).toBe('Renamed');
  });
});

describe('a host while the phone is offline', () => {
  beforeEach(() => {
    resetHosts();
    reportHost('h', { platform: 'darwin' }, false);
  });

  it('says when the server last reported it, and neither online nor offline', () => {
    const h = { ...usePresenceStore.getState().hosts['h']!, lastSeenAt: 1_000_000 };
    const now = h.lastSeenAt + 3 * 60_000;
    expect(hostSubtitle(h, true, now)).toBe(`macOS · last seen ${sinceLabel(h.lastSeenAt, now)}`);
    expect(hostSubtitle(h, false, now)).toContain('offline since');
  });
});
