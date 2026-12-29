// Jobs tab — full parity with web's /jobs page (spec/15 § Jobs screen):
// sort + filter controls, the four status sections, last-fired/queued/chat
// link, and per-row Archive/Delete. `jobs.test.tsx` covers the base
// list/toggle behaviour; this file covers everything added for parity.

import { lastFailure } from './helpers/errorTitle';
import { usePresenceStore } from '@patch/client';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Jobs from '../app/(tabs)/jobs';
import {
  renderRN,
  findHost,
  findAllHost,
  queryHost,
  byTestId,
  hasText,
  textOf,
  actAsync,
  flush,
} from './testUtils/render';
import { api } from '../src/api/rest';
import { __getLastAlert, __clearLastAlert } from './stubs/react-native';
import { __resetRouterMock, routerMock } from './stubs/expo-router';
import { __clearAllMmkv } from './stubs/mmkv';

import { ApiError, clearDeviceCopies } from '@patch/client';
import { mockClientApi } from './testUtils/mockClientApi';
import { resetOutbox } from './testUtils/outbox';
vi.mock('../src/api/rest', () => ({
  api: {
    listAddresses: vi.fn(),
    enableJob: vi.fn(),
    disableJob: vi.fn(),
    deleteJob: vi.fn(),
    runJob: vi.fn(),
  },
}));

const listJobsSpy = vi.fn();
const patchJobSpy = vi.fn();

function openPicker(r: ReturnType<typeof renderRN>, pickerTestId: string): void {
  findHost(r.root, byTestId(pickerTestId)).props.onPress();
}
function pickOption(r: ReturnType<typeof renderRN>, pickerTestId: string, optionId: string): void {
  openPicker(r, pickerTestId);
  findHost(r.root, byTestId(`${pickerTestId}-option-${optionId}`)).props.onPress();
}
function visibleRowIds(r: ReturnType<typeof renderRN>): string[] {
  return findAllHost(r.root, (i) => String(i.props['testID'] ?? '').startsWith('job-row-')).map(
    (i) => String(i.props['testID']).replace('job-row-', ''),
  );
}

beforeEach(() => {
  clearDeviceCopies();
  resetOutbox();
  listJobsSpy.mockReset();
  patchJobSpy.mockReset().mockReturnValue(new Promise(() => {}));
  mockClientApi({ listJobs: listJobsSpy, patchJob: patchJobSpy });
  listJobsSpy.mockReset();
  vi.mocked(api.listAddresses).mockReset().mockResolvedValue({ addresses: [] });
  vi.mocked(api.enableJob).mockReset().mockResolvedValue(undefined);
  vi.mocked(api.disableJob).mockReset().mockResolvedValue(undefined);
  patchJobSpy.mockReset().mockReturnValue(new Promise(() => {}));
  vi.mocked(api.deleteJob).mockReset().mockResolvedValue(undefined);
  vi.mocked(api.runJob).mockReset().mockResolvedValue({ status: 'sent', fireId: 'f1' });
  __clearLastAlert();
  __resetRouterMock();
  __clearAllMmkv();
  usePresenceStore.setState({ hosts: {} });
});

describe('Jobs tab — sections', () => {
  const JOBS = [
    {
      id: 'r1',
      name: 'Plain job',
      enabled: true,
      trigger: { type: 'cron', expression: '0 9 * * *' },
    },
    {
      id: 'o1',
      name: 'First fire pending',
      enabled: true,
      oneOff: true,
      trigger: { type: 'cron', expression: '0 9 * * *' },
    },
    {
      id: 'e1',
      name: 'Retired job',
      enabled: true,
      expiredAt: 1000,
      trigger: { type: 'cron', expression: '0 9 * * *' },
    },
    {
      id: 'a1',
      name: 'Stored job',
      enabled: true,
      archived: true,
      trigger: { type: 'cron', expression: '0 9 * * *' },
    },
  ];

  it('draws no section headers when only recurring jobs exist', async () => {
    listJobsSpy.mockResolvedValue({ jobs: [JOBS[0]] });
    const r = renderRN(<Jobs />);
    await flush();
    expect(hasText(r.root, 'Recurring')).toBe(false);
    expect(visibleRowIds(r)).toEqual(['r1']);
  });

  it('splits into four sections, Expired/Archived collapsed behind a count', async () => {
    listJobsSpy.mockResolvedValue({ jobs: JOBS });
    const r = renderRN(<Jobs />);
    await flush();
    expect(hasText(r.root, 'Recurring')).toBe(true);
    expect(hasText(r.root, 'One-off')).toBe(true);
    expect(hasText(r.root, 'Expired')).toBe(true);
    expect(hasText(r.root, 'Archived')).toBe(true);
    // Recurring + one-off are always open; expired/archived start closed.
    expect(visibleRowIds(r)).toEqual(['r1', 'o1']);
    expect(findHost(r.root, byTestId('jobs-jobsExpired-count')).props.children).toBe(1);
    expect(findHost(r.root, byTestId('jobs-jobsArchived-count')).props.children).toBe(1);
  });

  it('tapping the Expired header opens it, revealing its row with a disabled switch', async () => {
    listJobsSpy.mockResolvedValue({ jobs: JOBS });
    const r = renderRN(<Jobs />);
    await flush();
    findHost(r.root, byTestId('jobs-jobsExpired-toggle')).props.onPress();
    await flush();
    expect(visibleRowIds(r)).toEqual(['r1', 'o1', 'e1']);
    expect(findHost(r.root, byTestId('job-toggle-e1')).props.disabled).toBe(true);
  });

  it('tapping the Archived header opens it, revealing its row with a disabled switch', async () => {
    listJobsSpy.mockResolvedValue({ jobs: JOBS });
    const r = renderRN(<Jobs />);
    await flush();
    findHost(r.root, byTestId('jobs-jobsArchived-toggle')).props.onPress();
    await flush();
    expect(visibleRowIds(r)).toEqual(['r1', 'o1', 'a1']);
    expect(findHost(r.root, byTestId('job-toggle-a1')).props.disabled).toBe(true);
  });
});

describe('Jobs tab — sort', () => {
  const JOBS = [
    {
      id: 'b',
      name: 'Bravo',
      enabled: true,
      createdAt: 10,
      trigger: { type: 'cron', expression: '0 9 * * *' },
    },
    {
      id: 'a',
      name: 'Alpha',
      enabled: true,
      createdAt: 30,
      trigger: { type: 'cron', expression: '0 9 * * *' },
    },
    {
      id: 'c',
      name: 'Charlie',
      enabled: true,
      createdAt: 20,
      trigger: { type: 'cron', expression: '0 9 * * *' },
    },
  ];

  it('defaults to Last fired, and offers Name / Created', async () => {
    listJobsSpy.mockResolvedValue({ jobs: JOBS });
    const r = renderRN(<Jobs />);
    await flush();
    expect(hasText(findHost(r.root, byTestId('jobs-sort')), 'Last fired')).toBe(true);
  });

  it('Name orders case-insensitively', async () => {
    listJobsSpy.mockResolvedValue({ jobs: JOBS });
    const r = renderRN(<Jobs />);
    await flush();
    pickOption(r, 'jobs-sort', 'name');
    expect(visibleRowIds(r)).toEqual(['a', 'b', 'c']);
  });

  it('Created orders newest first', async () => {
    listJobsSpy.mockResolvedValue({ jobs: JOBS });
    const r = renderRN(<Jobs />);
    await flush();
    pickOption(r, 'jobs-sort', 'created');
    expect(visibleRowIds(r)).toEqual(['a', 'c', 'b']);
  });
});

describe('Jobs tab — filters', () => {
  const JOBS = [
    { id: 'on', name: 'On', enabled: true, trigger: { type: 'cron', expression: '0 9 * * *' } },
    {
      id: 'off',
      name: 'Off',
      enabled: false,
      trigger: { type: 'webhook', check: { type: 'none' } },
    },
  ];

  it('narrows by status', async () => {
    listJobsSpy.mockResolvedValue({ jobs: JOBS });
    const r = renderRN(<Jobs />);
    await flush();
    pickOption(r, 'jobs-filter-status', 'disabled');
    expect(visibleRowIds(r)).toEqual(['off']);
  });

  it('narrows by trigger type', async () => {
    listJobsSpy.mockResolvedValue({ jobs: JOBS });
    const r = renderRN(<Jobs />);
    await flush();
    pickOption(r, 'jobs-filter-trigger', 'webhook');
    expect(visibleRowIds(r)).toEqual(['off']);
  });

  const MODEL_JOBS = [
    { ...JOBS[0], id: 'opus', name: 'Opus', action: { type: 'spawn', model: 'claude-opus-5-5' } },
    { ...JOBS[0], id: 'unset', name: 'Unset', action: { type: 'spawn' } },
    { ...JOBS[0], id: 'script', name: 'Script', action: { type: 'script' } },
  ];

  it('narrows by model, naming the choice on the pill', async () => {
    listJobsSpy.mockResolvedValue({ jobs: MODEL_JOBS });
    const r = renderRN(<Jobs />);
    await flush();
    expect(hasText(findHost(r.root, byTestId('jobs-filter-model')), 'Any model')).toBe(true);
    pickOption(r, 'jobs-filter-model', 'claude-opus-5-5');
    expect(visibleRowIds(r)).toEqual(['opus']);
    expect(hasText(findHost(r.root, byTestId('jobs-filter-model')), 'Opus 5.5')).toBe(true);
  });

  it('narrows to the jobs with no model set', async () => {
    listJobsSpy.mockResolvedValue({ jobs: MODEL_JOBS });
    const r = renderRN(<Jobs />);
    await flush();
    pickOption(r, 'jobs-filter-model', '__unset__');
    expect(visibleRowIds(r)).toEqual(['unset']);
  });

  it('narrows to the steps of a sequence', async () => {
    listJobsSpy.mockResolvedValue({
      jobs: [...JOBS, { id: 'step', name: 'Step', enabled: true, trigger: { type: 'follows' } }],
    });
    const r = renderRN(<Jobs />);
    await flush();
    pickOption(r, 'jobs-filter-trigger', 'follows');
    expect(visibleRowIds(r)).toEqual(['step']);
  });

  it('composes with search', async () => {
    listJobsSpy.mockResolvedValue({ jobs: JOBS });
    const r = renderRN(<Jobs />);
    await flush();
    pickOption(r, 'jobs-filter-status', 'enabled');
    findHost(r.root, byTestId('jobs-search')).props.onChangeText('off');
    expect(visibleRowIds(r)).toEqual([]);
  });
});

describe('Jobs tab — last-fired, queued, chat link', () => {
  const JOB = {
    id: 'j1',
    name: 'Digest',
    enabled: true,
    queued: 3,
    trigger: { type: 'cron', expression: '0 9 * * *' },
    action: { type: 'continue', hostId: 'd1', folder: '/p', skill: 'digest' },
  };

  it('shows "never" with no latestRun, and the queued count', async () => {
    listJobsSpy.mockResolvedValue({ jobs: [JOB] });
    const r = renderRN(<Jobs />);
    await flush();
    expect(hasText(findHost(r.root, byTestId('job-last-fired-j1')), 'never')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('job-queued-j1')), '3 queued')).toBe(true);
  });

  it('an unkeyed persistent chat action always has an open-chat link, which navigates', async () => {
    listJobsSpy.mockResolvedValue({ jobs: [JOB] });
    const r = renderRN(<Jobs />);
    await flush();
    findHost(r.root, byTestId('job-chat-j1')).props.onPress();
    expect(routerMock.push).toHaveBeenCalledWith('/chats/jobchat-j1');
  });

  it('a spawn job with no run yet has no chat link', async () => {
    listJobsSpy.mockResolvedValue({
      jobs: [{ ...JOB, action: { type: 'spawn', hostId: 'd1', folder: '/p', skill: 'digest' } }],
    });
    const r = renderRN(<Jobs />);
    await flush();
    expect(queryHost(r.root, byTestId('job-chat-j1'))).toBeNull();
  });

  it('a spawn job that has fired links to the latest run’s chat', async () => {
    listJobsSpy.mockResolvedValue({
      jobs: [
        {
          ...JOB,
          action: { type: 'spawn', hostId: 'd1', folder: '/p', skill: 'digest' },
          latestRun: { ts: Date.now(), status: 'ok', chatId: 'chat-77' },
        },
      ],
    });
    const r = renderRN(<Jobs />);
    await flush();
    findHost(r.root, byTestId('job-chat-j1')).props.onPress();
    expect(routerMock.push).toHaveBeenCalledWith('/chats/chat-77');
  });
});

describe('Jobs tab — archive', () => {
  const JOB = {
    id: 'j1',
    name: 'Digest',
    enabled: true,
    trigger: { type: 'cron', expression: '0 9 * * *' },
  };

  it('archiving moves the row into the Archived section, no confirmation asked', async () => {
    listJobsSpy.mockResolvedValue({ jobs: [JOB] });
    const r = renderRN(<Jobs />);
    await flush();
    findHost(r.root, byTestId('job-archive-j1')).props.onPress();
    await flush();
    expect(patchJobSpy).toHaveBeenCalledWith('j1', { archived: true }, expect.anything());
    expect(__getLastAlert()).toBeNull();
    expect(hasText(r.root, 'Archived')).toBe(true);
  });

  it('run now fires the job and stays on the list, with no alert', async () => {
    listJobsSpy.mockResolvedValue({ jobs: [JOB] });
    const r = renderRN(<Jobs />);
    await flush();
    await actAsync(async () => {
      findHost(r.root, byTestId('job-run-now-j1')).props.onPress();
      await flush();
    });
    expect(api.runJob).toHaveBeenCalledWith('j1');
    expect(__getLastAlert()).toBeNull();
    expect(routerMock.push).not.toHaveBeenCalled();
  });

  it('a failed run now alerts and stays on the list', async () => {
    listJobsSpy.mockResolvedValue({ jobs: [JOB] });
    vi.mocked(api.runJob).mockRejectedValue(new Error('offline'));
    const r = renderRN(<Jobs />);
    await flush();
    await actAsync(async () => {
      findHost(r.root, byTestId('job-run-now-j1')).props.onPress();
      await flush();
    });
    expect(lastFailure()?.title).toBe('Run failed');
    expect(routerMock.push).not.toHaveBeenCalled();
  });

  it('a refused archive reverts with no Alert', async () => {
    listJobsSpy.mockResolvedValue({ jobs: [JOB] });
    patchJobSpy.mockRejectedValue(new Error('refused'));
    const r = renderRN(<Jobs />);
    await flush();
    await actAsync(async () => {
      findHost(r.root, byTestId('job-archive-j1')).props.onPress();
      await flush();
    });
    expect(__getLastAlert()).toBeNull();
    // Reverted: still in the plain (ungrouped) list, not Archived.
    expect(hasText(r.root, 'Archived')).toBe(false);
  });

  it('unarchiving an archived row brings it back', async () => {
    listJobsSpy.mockResolvedValue({ jobs: [{ ...JOB, archived: true }] });
    const r = renderRN(<Jobs />);
    await flush();
    findHost(r.root, byTestId('jobs-jobsArchived-toggle')).props.onPress();
    await flush();
    findHost(r.root, byTestId('job-archive-j1')).props.onPress();
    await flush();
    expect(patchJobSpy).toHaveBeenCalledWith('j1', { archived: false }, expect.anything());
  });
});

describe('Jobs tab — delete', () => {
  const JOB = {
    id: 'j1',
    name: 'Digest',
    enabled: true,
    trigger: { type: 'cron', expression: '0 9 * * *' },
  };

  it('asks for confirmation before deleting', async () => {
    listJobsSpy.mockResolvedValue({ jobs: [JOB] });
    const r = renderRN(<Jobs />);
    await flush();
    findHost(r.root, byTestId('job-delete-j1')).props.onPress();
    const alert = __getLastAlert();
    expect(alert?.title).toBe('Delete job?');
    expect(alert?.buttons?.map((b) => b.text)).toEqual(['Cancel', 'Delete']);
    expect(api.deleteJob).not.toHaveBeenCalled();
  });

  const confirmDelete = async (r: ReturnType<typeof renderRN>): Promise<void> => {
    findHost(r.root, byTestId('job-delete-j1')).props.onPress();
    const alert = __getLastAlert();
    await actAsync(async () => {
      alert!.buttons!.find((b) => b.text === 'Delete')!.onPress!();
      await flush();
    });
  };

  it('confirming hides the row at once, with no connection, and sends the delete when it can', async () => {
    listJobsSpy.mockResolvedValue({ jobs: [JOB] });
    const deleteSpy = vi.fn().mockReturnValue(new Promise(() => {}));
    mockClientApi({ deleteJob: deleteSpy });
    const r = renderRN(<Jobs />);
    await flush();
    expect(findHost(r.root, byTestId('job-delete-j1')).props['disabled']).toBeFalsy();
    await confirmDelete(r);
    expect(deleteSpy).toHaveBeenCalledWith('j1', expect.anything());
    expect(visibleRowIds(r)).toEqual([]);
  });

  it('a delete the server refuses brings the row back with the refusal and Send again / Discard', async () => {
    listJobsSpy.mockResolvedValue({ jobs: [JOB] });
    mockClientApi({
      deleteJob: vi.fn().mockRejectedValue(
        new ApiError(403, 'forbidden', {
          error: 'forbidden',
          message: 'only the owner may delete',
        }),
      ),
    });
    const r = renderRN(<Jobs />);
    await flush();
    await confirmDelete(r);
    await actAsync(flush);
    expect(visibleRowIds(r)).toEqual(['j1']);
    const note = findAllHost(r.root, (i) =>
      String(i.props['testID'] ?? '').startsWith('job-change-note-'),
    );
    expect(note).toHaveLength(1);
    expect(textOf(note[0]!)).toContain('Delete job');
    // The server's own sentence is what is read, not just that the host refused.
    expect(textOf(note[0]!)).toContain('only the owner may delete');
    const discard = findAllHost(r.root, (i) =>
      String(i.props['testID'] ?? '').startsWith('job-change-discard-'),
    )[0]!;
    await actAsync(async () => {
      discard.props.onPress();
      await flush();
    });
    expect(
      findAllHost(r.root, (i) => String(i.props['testID'] ?? '').startsWith('job-change-note-')),
    ).toHaveLength(0);
  });

  it('cancelling does nothing', async () => {
    listJobsSpy.mockResolvedValue({ jobs: [JOB] });
    const r = renderRN(<Jobs />);
    await flush();
    findHost(r.root, byTestId('job-delete-j1')).props.onPress();
    const alert = __getLastAlert();
    expect(alert?.buttons?.find((b) => b.text === 'Cancel')?.onPress).toBeUndefined();
    expect(visibleRowIds(r)).toEqual(['j1']);
  });
});

describe('Jobs tab — search matches the action label too', () => {
  it('finds a job by the skill it runs, resolving the host name it shows', async () => {
    usePresenceStore.setState({
      hosts: {
        d1: {
          hostId: 'd1',
          online: true,
          lastSeenAt: 1,
          host: { hostName: 'Mac mini' },
          accounts: {},
        },
      },
    });
    listJobsSpy.mockResolvedValue({
      jobs: [
        {
          id: 'j1',
          name: 'Weekly check-in',
          enabled: true,
          trigger: { type: 'cron', expression: '0 9 * * *' },
          action: { type: 'spawn', hostId: 'd1', folder: '/home/tom/p', skill: 'life-coach' },
        },
      ],
    });
    const r = renderRN(<Jobs />);
    await flush();
    expect(hasText(r.root, 'life-coach · Mac mini · /home/tom/p')).toBe(true);
    findHost(r.root, byTestId('jobs-search')).props.onChangeText('life-coach');
    expect(visibleRowIds(r)).toEqual(['j1']);
  });
});
