import { describe, it, expect } from 'vitest';
import { archiveCancelled } from '../src/pending-work.js';

const noSubscriptions = { ofChat: () => [] };

const idle = {
  chatId: 'c1',
  pendingWake: null,
  goalSet: null,
  backgroundTasks: 0,
  runningAgents: 0,
  chatStatus: undefined,
};

describe('archiveCancelled', () => {
  it('reports a wake, a loop and a running turn as cancelled by archive', () => {
    const once = archiveCancelled(
      { ...idle, pendingWake: { message: 'm', fireAt: 5 } },
      noSubscriptions,
    );
    expect(once).toMatchObject({ turn: false, wake: { fireAt: 5 } }, noSubscriptions);
    const loop = archiveCancelled(
      { ...idle, pendingWake: { message: 'm', fireAt: 0, every: 60000 } },
      noSubscriptions,
    );
    expect(loop.wake).toEqual({ fireAt: 0, every: 60000 });
    const running = archiveCancelled(
      { ...idle, chatStatus: { state: 'running' } as never },
      noSubscriptions,
    );
    expect(running.turn).toBe(true);
  });
});
