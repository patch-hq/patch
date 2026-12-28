// A job and its runs (design runs.html): what each run says, Run now, Edit, and opening a run's chat.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import JobRuns from '../app/settings/job-runs';
import {
  renderRN,
  findHost,
  findAllHost,
  byTestId,
  hasText,
  textOf,
  actAsync,
  flush,
} from './testUtils/render';
import { api } from '../src/api/rest';
import { __getLastAlert, __clearLastAlert } from './stubs/react-native';
import { routerMock, __resetRouterMock, __setLocalSearchParams } from './stubs/expo-router';
import { clearDeviceCopies } from '@patch/client';
import { putSettings } from './testUtils/settingsFixtures';
import { mockClientApi } from './testUtils/mockClientApi';
import { resetOutbox } from './testUtils/outbox';

vi.mock('../src/api/rest', () => ({
  api: { jobRuns: vi.fn(), runJob: vi.fn(), listAddresses: vi.fn() },
}));

const JOB = {
  id: 'j1',
  name: 'New photos',
  enabled: true,
  trigger: { type: 'cron', expression: '*/5 * * * *' },
  filter: null,
  action: { type: 'spawn', hostId: 'd1', folder: '/home/tom/photos', prompt: 'go' },
  createdAt: 0,
  updatedAt: 0,
};

const at = (h: number, m: number): number =>
  Date.now() - ((new Date().getHours() - h) * 60 + (new Date().getMinutes() - m)) * 60_000;

const RUNS = [
  {
    ts: at(13, 5),
    jobId: 'j1',
    status: 'gate-held',
    action: { type: 'spawn', output: 'Nothing new' },
  },
  {
    ts: at(13, 0),
    jobId: 'j1',
    status: 'gate-error',
    error: 'Exited 1 without printing why. Print a reason to skip the run.',
    action: { type: 'script', exitCode: 1 },
  },
  {
    ts: at(12, 55),
    jobId: 'j1',
    status: 'gate-error',
    error: 'nosuchcommand: command not found',
    action: { type: 'script', exitCode: 127 },
  },
  { ts: at(12, 50), jobId: 'j1', status: 'ok', action: { type: 'spawn', chatId: 'c1' } },
  {
    ts: at(12, 45),
    jobId: 'j1',
    status: 'gate-held',
    action: { type: 'spawn', output: 'Nothing new' },
  },
];

beforeEach(() => {
  clearDeviceCopies();
  resetOutbox();
  mockClientApi({ listJobs: async () => ({ jobs: [JOB] }) });
  putSettings({ preferences: { timezone: 'UTC' } });
  vi.mocked(api.jobRuns)
    .mockReset()
    .mockResolvedValue({ runs: RUNS } as never);
  vi.mocked(api.runJob).mockReset().mockResolvedValue({ status: 'sent', fireId: 'f' });
  __resetRouterMock();
  __clearLastAlert();
  __setLocalSearchParams({ id: 'j1' });
});

describe('Job runs', () => {
  it('shows the job, its three facts and its runs in the design’s words', async () => {
    const r = renderRN(<JobRuns />);
    await flush();
    expect(api.jobRuns).toHaveBeenCalledWith('j1', 100);
    const text = textOf(r.root);
    expect(text).toContain('New photos');
    expect(text).toContain('Skipped: Nothing new');
    expect(text).toContain('Check broke');
    // The full reason, and the exit code beside one that does not say it.
    expect(text).toContain('Exited 1 without printing why. Print a reason to skip the run.');
    expect(text).toContain('nosuchcommand: command not found');
    expect(text).toContain('exit 127');
    // A reason that says how it exited is not repeated.
    expect(text).not.toMatch(/exit 1(?!\d)/);
    expect(text).toContain('Folder');
    expect(text).toContain('photos');
  });

  it('hides and shows the skipped runs, with their number', async () => {
    const r = renderRN(<JobRuns />);
    await flush();
    expect(findAllHost(r.root, byTestId('run-row'))).toHaveLength(5);
    expect(textOf(findHost(r.root, byTestId('runs-hide-skipped')))).toBe('Hide 2 skipped');
    await actAsync(async () => findHost(r.root, byTestId('runs-hide-skipped')).props.onPress());
    expect(findAllHost(r.root, byTestId('run-row'))).toHaveLength(3);
    expect(textOf(findHost(r.root, byTestId('runs-hide-skipped')))).toBe('Show 2 skipped');
  });

  it('a run that made a chat opens it', async () => {
    const r = renderRN(<JobRuns />);
    await flush();
    const rows = findAllHost(r.root, byTestId('run-row'));
    rows[3]?.props.onPress();
    expect(routerMock.push).toHaveBeenCalledWith('/chats/c1');
    expect(rows[0]?.props.disabled).toBe(true);
  });

  it('Run now starts a run and reads the runs again, without leaving', async () => {
    const r = renderRN(<JobRuns />);
    await flush();
    await actAsync(async () => {
      findHost(r.root, byTestId('job-run-now')).props.onPress();
      await flush();
    });
    expect(api.runJob).toHaveBeenCalledWith('j1');
    expect(api.jobRuns).toHaveBeenCalledTimes(2);
    expect(routerMock.push).not.toHaveBeenCalled();
  });

  it('re-reads the runs while in front, so a run started now appears without leaving', async () => {
    const ticks: Array<() => void> = [];
    const real = globalThis.setInterval;
    const spy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((
      fn: () => void,
      ms?: number,
    ) => {
      if (ms === 1000) {
        ticks.push(fn);
        return 0 as never;
      }
      return real(fn, ms);
    }) as never);
    const r = renderRN(<JobRuns />);
    await flush();
    spy.mockRestore();
    const reread = ticks.find((t) => t.toString().includes('tick'));
    expect(reread).toBeDefined();
    await actAsync(async () => {
      findHost(r.root, byTestId('job-run-now')).props.onPress();
      await flush();
    });
    const after = vi.mocked(api.jobRuns).mock.calls.length;
    await actAsync(async () => {
      reread?.();
      await flush();
    });
    // Within the seconds after Run now every tick reads the runs again.
    expect(vi.mocked(api.jobRuns).mock.calls.length).toBe(after + 1);
  });

  it('a refused Run now says why in the server’s words', async () => {
    vi.mocked(api.runJob).mockRejectedValue(new Error('Host Mac is offline'));
    const r = renderRN(<JobRuns />);
    await flush();
    await actAsync(async () => {
      findHost(r.root, byTestId('job-run-now')).props.onPress();
      await flush();
    });
    expect(__getLastAlert()?.message).toBe('Host Mac is offline');
  });

  it('Edit opens the editor for this job', async () => {
    const r = renderRN(<JobRuns />);
    await flush();
    findHost(r.root, byTestId('job-edit')).props.onPress();
    expect(routerMock.push).toHaveBeenCalledWith('/settings/job-editor?id=j1');
  });

  it('a failure to read the runs is shown in place', async () => {
    vi.mocked(api.jobRuns).mockRejectedValue(new Error('Server asleep'));
    const r = renderRN(<JobRuns />);
    await flush();
    expect(hasText(r.root, 'Server asleep')).toBe(true);
  });
});
