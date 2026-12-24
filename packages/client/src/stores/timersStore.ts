// The timers Patch is keeping (spec/16 § Timers and alarms), mirrored from the
// server: the greeting carries every live timer and `timers.changed` replaces
// the list after each change. Nothing is counted down here; a display works the
// time left out of `endsAt` against the clock.

import { createAccountStore } from './accountStore.js';
import { errorCopy, type Timer, type TimerRequest } from '@patch/wire';
import { platform } from '../platform.js';
import { api } from '../rest/endpoints/index.js';

interface TimersState {
  timers: Timer[];
  apply(timers: Timer[]): void;
  act(req: TimerRequest): Promise<void>;
}

export const useTimersStore = createAccountStore<TimersState>((set) => ({
  timers: [],
  apply: (timers) => set({ timers }),
  async act(req) {
    try {
      await api.timerAction(req);
    } catch (e) {
      platform().toast.error(errorCopy.failed('timer'), { detail: e as Error });
    }
  },
}));
