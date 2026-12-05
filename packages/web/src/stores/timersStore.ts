// The timers Patch is keeping (spec/16 § Timers and alarms), mirrored from the
// server: the greeting carries every live timer and `timers.changed` replaces
// the list after each change. Nothing is counted down here; a display works the
// time left out of `endsAt` against the clock.

import { create } from 'zustand';
import type { Timer, TimerRequest } from '@patch/wire';
import { api } from '../api/rest.js';
import { useUiStore } from './uiStore.js';
import { errorCopy } from '@patch/wire';

interface TimersState {
  timers: Timer[];
  apply(timers: Timer[]): void;
  act(req: TimerRequest): Promise<void>;
}

export const useTimersStore = create<TimersState>((set) => ({
  timers: [],
  apply: (timers) => set({ timers }),
  async act(req) {
    try {
      await api.timerAction(req);
    } catch (e) {
      useUiStore.getState().pushError(errorCopy.failed('timer'), { detail: (e as Error).message });
    }
  },
}));
