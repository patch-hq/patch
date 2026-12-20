import { create } from 'zustand';

interface OutageState {
  /** The link has been down in the foreground past the grace: the amber banner shows. */
  outageVisible: boolean;
  /** The outage has outlasted `SERVER_LOST_MS`: the banner calls the server lost. */
  serverLost: boolean;
  set(outage: { outageVisible: boolean; serverLost: boolean }): void;
}

export const useOutageStore = create<OutageState>((set) => ({
  outageVisible: false,
  serverLost: false,
  set: (outage) => set(outage),
}));
