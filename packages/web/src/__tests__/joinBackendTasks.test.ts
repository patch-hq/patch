import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api/rest.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/rest.js')>()),
  api: { hostJoinStatus: vi.fn() },
}));

const { api, ApiError } = await import('../api/rest.js');
const { useAppTasksStore } = await import('../stores/appTasksStore.js');
const {
  syncJoinTask,
  joinTaskId,
  followJoinInBackground,
  endJoinTask,
  JOIN_CODE_LOST,
  JOIN_CONTACT_LOST,
  FOLLOW_GIVE_UP_MS,
} = await import('../lib/joinTask.js');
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
    // Words for the row; what the installer printed is kept behind Details.
    expect(tasks()[0]).toMatchObject({
      state: 'failed',
      error: 'It did not install. Try again from Settings → Hosts.',
      detail: 'no space left',
    });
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

  it('retries a failed poll with backoff and keeps the task running', async () => {
    vi.useFakeTimers();
    const status = vi.mocked(api.hostJoinStatus);
    status.mockReset();
    status
      .mockResolvedValueOnce({ stage: 'download', bytes: 1, total: 2, expiresAt: 1 })
      .mockRejectedValueOnce(new Error('fetch failed'))
      .mockRejectedValueOnce(new Error('fetch failed'))
      .mockResolvedValueOnce({ stage: 'done', expiresAt: 1 });
    followJoinInBackground('c10');
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1000); // poll → fails
    expect(tasks()[0]).toMatchObject({ state: 'running' });
    await vi.advanceTimersByTimeAsync(2000); // retry → fails
    expect(tasks()[0]).toMatchObject({ state: 'running' });
    await vi.advanceTimersByTimeAsync(4000); // retry → done
    expect(tasks()).toEqual([]);
    expect(useAppTasksStore.getState().finished[0]?.message).toBe('Computer or server added');
  });

  it('fails the task, in words, only after the server has been gone a long while', async () => {
    vi.useFakeTimers();
    const status = vi.mocked(api.hostJoinStatus);
    status.mockReset();
    status.mockResolvedValueOnce({ stage: 'download', bytes: 1, total: 2, expiresAt: 1 });
    status.mockRejectedValue(new Error('fetch failed'));
    followJoinInBackground('c11');
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(FOLLOW_GIVE_UP_MS - 5000);
    expect(tasks()[0]).toMatchObject({ state: 'running' });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(tasks()[0]).toMatchObject({ state: 'failed', error: JOIN_CONTACT_LOST });
  });

  it('says the command is no longer valid when the server does not know its code', async () => {
    vi.useFakeTimers();
    const status = vi.mocked(api.hostJoinStatus);
    status.mockReset();
    status
      .mockResolvedValueOnce({ stage: 'connected', expiresAt: 1 })
      .mockRejectedValueOnce(new ApiError(404, 'unknown code', null));
    followJoinInBackground('c12');
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(tasks()[0]).toMatchObject({ state: 'failed', error: JOIN_CODE_LOST });
    expect(status).toHaveBeenCalledTimes(2);
  });

  it('ends a task whose code the server forgot, and leaves other tasks alone', () => {
    syncJoinTask('c13', { stage: 'connected', expiresAt: 1 });
    endJoinTask('c13');
    endJoinTask('never-started');
    expect(tasks()).toHaveLength(1);
    expect(tasks()[0]).toMatchObject({ state: 'failed', error: JOIN_CODE_LOST });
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
