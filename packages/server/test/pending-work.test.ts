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
    expect(once).toMatchObject({ turn: false, wake: { fireAt: 5 } });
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

  it('counts the subscriptions that end with the chat', () => {
    const subscriptions = { ofChat: (chatId: string) => (chatId === 'c1' ? [{} as never] : []) };
    expect(archiveCancelled(idle, subscriptions).watches).toBe(1);
  });
});
