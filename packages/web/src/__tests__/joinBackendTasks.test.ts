import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api/rest.js', () => ({ api: { hostJoinStatus: vi.fn() } }));

const { api } = await import('../api/rest.js');
const { useAppTasksStore } = await import('../stores/appTasksStore.js');
const { syncJoinTask, joinTaskId, followJoinInBackground } = await import('../lib/joinTask.js');
const { syncBackendTasks, backendTaskId, resetBackendTasksForTest } =
  await import('../lib/backendTasks.js');

const tasks = () => useAppTasksStore.getState().tasks;

beforeEach(() => {
  useAppTasksStore.setState({ tasks: [], finished: [] });
  resetBackendTasksForTest();
  vi.useRealTimers();
});

describe('adding a machine as a bell task', () => {
  it('starts when the machine connects and moves with its stages and live MB', () => {
    syncJoinTask('c1', { stage: 'waiting', expiresAt: 1 });
    expect(tasks()).toEqual([]);
    syncJoinTask('c1', { stage: 'connected', name: 'Studio', expiresAt: 1 });
    expect(tasks()[0]).toMatchObject({
      id: joinTaskId('c1'),
      label: 'Adding Studio',
      href: '/settings/hosts',
      figure: 'Connected',
    });
    syncJoinTask('c1', {
      stage: 'download',
      name: 'Studio',
      bytes: 24 * 1024 * 1024,
      total: 48 * 1024 * 1024,
      expiresAt: 1,
    });
    expect(tasks()[0]!.figure).toBe('24 of 48 MB');
    expect(tasks()[0]!.progress).toBeCloseTo(1.5 / 3);
    syncJoinTask('c1', { stage: 'start', name: 'Studio', expiresAt: 1 });
    expect(tasks()[0]!.figure).toBe('Starting agents');
  });

  it('finishing turns it into an entry; a failure stays as a failed row in words', () => {
    syncJoinTask('c1', { stage: 'connected', expiresAt: 1 });
    syncJoinTask('c1', { stage: 'done', expiresAt: 1 });
    expect(tasks()).toEqual([]);
    expect(useAppTasksStore.getState().finished[0]?.message).toBe('Computer or server added');
    syncJoinTask('c2', { stage: 'connected', expiresAt: 1 });
    syncJoinTask('c2', { stage: 'failed', message: 'no space left', expiresAt: 1 });
    expect(tasks()[0]).toMatchObject({ state: 'failed', error: 'no space left' });
  });

  it('keeps following in the background until the machine is done', async () => {
    vi.useFakeTimers();
    const status = vi.mocked(api.hostJoinStatus);
    status
      .mockResolvedValueOnce({ stage: 'download', bytes: 1, total: 2, expiresAt: 1 })
      .mockResolvedValueOnce({ stage: 'done', expiresAt: 1 });
    followJoinInBackground('c9');
    followJoinInBackground('c9');
    await vi.advanceTimersByTimeAsync(0);
    expect(tasks()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(tasks()).toEqual([]);
    expect(status).toHaveBeenCalledTimes(2);
  });
});

function hosts(state: 'installing' | 'present' | 'failed') {
  return {
    h1: {
      hostId: 'h1',
      online: true,
      host: {
        label: 'Studio',
        backends: [
          {
            id: 'claude-code',
            label: 'Claude Code',
            version: null,
            state,
            ...(state === 'failed' ? { error: 'curl failed' } : {}),
          },
        ],
      },
    },
  } as never;
}

describe('agent CLI installs as bell tasks', () => {
  it('shows while installing and becomes an entry when present', () => {
    syncBackendTasks(hosts('installing'));
    expect(tasks()[0]).toMatchObject({ id: backendTaskId('h1', 'claude-code'), state: 'running' });
    syncBackendTasks(hosts('present'));
    expect(tasks()).toEqual([]);
    expect(useAppTasksStore.getState().finished[0]?.message).toBe('Claude Code is installed');
  });

  it('keeps the installer’s own reason when it fails', () => {
    syncBackendTasks(hosts('installing'));
    syncBackendTasks(hosts('failed'));
    expect(tasks()[0]).toMatchObject({ state: 'failed', error: 'curl failed' });
  });

  it('does not invent a task for a backend that was never installing', () => {
    syncBackendTasks(hosts('present'));
    expect(tasks()).toEqual([]);
  });
});
