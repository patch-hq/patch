import { createDeviceStore } from '@patch/client';
import { store } from './credential';

const RATE_KEY = 'patch.readRate';

export const READ_RATES = [1, 1.25, 1.5, 2] as const;

function isRate(n: number | undefined): n is number {
  return n !== undefined && (READ_RATES as readonly number[]).includes(n);
}

/** How fast clips play on this device. */
export const useReadRate = createDeviceStore<{ rate: number; setRate(rate: number): void }>(
  "a setting of this device's speaker, kept on the device",
  (set) => {
    const saved = store().getNumber(RATE_KEY);
    return {
      rate: isRate(saved) ? saved : 1,
      setRate(next) {
        if (!isRate(next)) throw new Error(`unknown read-aloud speed: ${next}`);
        store().set(RATE_KEY, next);
        set({ rate: next });
      },
    };
  },
);
