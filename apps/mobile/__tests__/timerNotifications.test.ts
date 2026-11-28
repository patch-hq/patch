// A timer's ring notification comes down once the timer is no longer ringing
// (spec/16 § Timers and alarms).

import { describe, it, expect } from 'vitest';
import type { Timer } from '@patch/wire';
import { dismissStoppedTimerNotifications } from '../src/lib/timerNotifications';
import * as Notifications from 'expo-notifications';

const stub = Notifications as unknown as {
  __setPresented: (p: unknown[]) => void;
  __getDismissed: () => string[];
  __clearDismissed: () => void;
};
const shown = (id: string, data: Record<string, unknown>) => ({
  request: { identifier: id, content: { data } },
});
const ringing = (id: string): Timer => ({
  id,
  label: '',
  kind: 'timer',
  endsAt: 1,
  totalMs: 1000,
  state: 'ringing',
});

describe('dismissStoppedTimerNotifications', () => {
  it('takes down a timer notification whose timer stopped ringing, and leaves the rest', async () => {
    stub.__clearDismissed();
    stub.__setPresented([
      shown('n1', { kind: 'timer', timerId: 'gone' }),
      shown('n2', { kind: 'timer', timerId: 'still' }),
      shown('n3', { chatId: 'c1' }),
    ]);
    await dismissStoppedTimerNotifications([ringing('still')]);
    expect(stub.__getDismissed()).toEqual(['n1']);
  });
});
