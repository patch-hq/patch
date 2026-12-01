import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../api/rest.js', () => ({
  api: { getNotifications: vi.fn(), markNotificationsRead: vi.fn() },
}));

const { useAppTasksStore } = await import('../stores/appTasksStore.js');
const { useNotificationsStore } = await import('../stores/notificationsStore.js');
const { startAppTask, dismissAppTask } = await import('../lib/appTasks.js');
const { NotificationBell } = await import('../components/NotificationBell.js');
const { usePresenceStore } = await import('../stores/presenceStore.js');
const { syncComponentTasks, resetComponentTasksForTest } = await import('../lib/componentTasks.js');

function resetStores(): void {
  useAppTasksStore.setState({ tasks: [], finished: [] });
  useNotificationsStore.setState({
    items: [],
    unread: 0,
    error: null,
    load: async () => {},
  });
  resetComponentTasksForTest();
}

function bell(): void {
  render(
    <MemoryRouter>
      <NotificationBell />
    </MemoryRouter>,
  );
}

describe('background tasks in the bell', () => {
  beforeEach(resetStores);

  it('a running task is a row with its figure and the bell spins', () => {
    const task = startAppTask({
      id: 't1',
      label: 'Speech model',
      doneMessage: 'Dictation is ready',
    });
    task.update(0.4, '236 of 590 MB');
    bell();
    expect(screen.getByTestId('notif-spinner')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('notif-bell'));
    const row = screen.getByTestId('notif-task-t1');
    expect(row).toHaveTextContent('Speech model');
    expect(row).toHaveTextContent('236 of 590 MB');
    expect(screen.getByRole('progressbar', { name: 'Speech model' })).toHaveAttribute(
      'aria-valuenow',
      '40',
    );
    expect(screen.queryByTestId('notif-empty')).toBeNull();
  });

  it('finishing turns the row into a normal entry that opens where it is used', () => {
    startAppTask({
      id: 't1',
      label: 'Speech model',
      doneMessage: 'Dictation is ready',
      href: '/settings/dictation',
    }).done();
    expect(useAppTasksStore.getState().tasks).toEqual([]);
    bell();
    expect(screen.queryByTestId('notif-spinner')).toBeNull();
    expect(screen.getByTestId('notif-bell')).toHaveAttribute(
      'aria-label',
      'Notifications, 1 unread',
    );
    fireEvent.click(screen.getByTestId('notif-bell'));
    expect(screen.getByText('Dictation is ready')).toBeInTheDocument();
  });

  it('a failed task says why, stops the spinner and can be dismissed', () => {
    startAppTask({ id: 't1', label: 'Speech model', doneMessage: 'x' }).fail('network dropped');
    bell();
    expect(screen.queryByTestId('notif-spinner')).toBeNull();
    fireEvent.click(screen.getByTestId('notif-bell'));
    expect(screen.getByTestId('notif-task-t1')).toHaveTextContent('network dropped');
    fireEvent.click(screen.getByLabelText('Dismiss'));
    expect(useAppTasksStore.getState().tasks).toEqual([]);
    dismissAppTask('t1');
  });

  it('starting the same id twice shows one row', () => {
    startAppTask({ id: 't1', label: 'A', doneMessage: 'x' });
    startAppTask({ id: 't1', label: 'A', doneMessage: 'x' });
    expect(useAppTasksStore.getState().tasks).toHaveLength(1);
  });
});

describe('host component downloads feed the bell', () => {
  beforeEach(resetStores);

  const hostWith = (state: string, progress?: number): never =>
    ({
      h1: {
        hostId: 'h1',
        online: true,
        host: {
          hostName: 'Studio',
          components: [
            {
              id: 'whisper',
              label: 'Whisper (local STT)',
              bytes: 1_500_000_000,
              state,
              ...(progress === undefined ? {} : { progress }),
            },
          ],
        },
      },
    }) as never;

  it('follows a download from start to ready', () => {
    syncComponentTasks(hostWith('downloading', 0.5));
    const [t] = useAppTasksStore.getState().tasks;
    expect(t).toMatchObject({
      id: 'component:h1:whisper',
      label: 'Whisper on Studio',
      progress: 0.5,
      figure: '750 of 1500 MB',
      href: '/settings/dictation',
    });
    syncComponentTasks(hostWith('installed'));
    expect(useAppTasksStore.getState().tasks).toEqual([]);
    expect(useAppTasksStore.getState().finished[0]?.message).toBe('Dictation is ready');
  });

  it('a failed download stays as a failed row', () => {
    syncComponentTasks(hostWith('downloading', 0.1));
    syncComponentTasks(hostWith('failed'));
    expect(useAppTasksStore.getState().tasks[0]).toMatchObject({ state: 'failed' });
  });

  it('subscribes to the presence store', async () => {
    const { startComponentTaskSync } = await import('../lib/componentTasks.js');
    const stop = startComponentTaskSync();
    act(() => usePresenceStore.setState({ hosts: hostWith('downloading', 0.2) }));
    expect(useAppTasksStore.getState().tasks).toHaveLength(1);
    stop();
  });
});
