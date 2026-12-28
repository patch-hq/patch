import { describe, expect, it, vi } from 'vitest';

const registered = vi.hoisted(() => new Map<string, () => (data: unknown) => Promise<void>>());
vi.mock('react-native', () => ({
  AppRegistry: {
    registerHeadlessTask: (key: string, provider: () => (data: unknown) => Promise<void>) =>
      registered.set(key, provider),
  },
}));

import { CALL_AWAKE_TASK, defineCallAwakeTask } from '../src/lib/callAwake';

describe('defineCallAwakeTask', () => {
  it('registers the task the native call service starts, under its key', () => {
    defineCallAwakeTask();
    expect(CALL_AWAKE_TASK).toBe('PatchCallAwake');
    expect(registered.has('PatchCallAwake')).toBe(true);
  });

  it('never settles by itself, so only the native side ends it', async () => {
    vi.useFakeTimers();
    try {
      defineCallAwakeTask();
      const task = registered.get(CALL_AWAKE_TASK)!();
      let settled = false;
      void task({}).then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(settled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
