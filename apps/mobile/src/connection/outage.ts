// What the user is shown of a dropped link. Android drops the socket whenever the app is backgrounded, so every
// open used to flash "Reconnecting…" for the second the reconnect took: the banner waits out a grace period, and
// a longer outage is called a lost server. The true state is never delayed; `connection` flips on the close itself.

import { type Connection, connectionPlatform, type LinkState } from '@patch/client';
import { useOutageStore } from '../stores/outageStore';

/** How long the link must be down, with the app in the foreground, before the amber banner says so (spec/12 § Surface connection state model). */
export const DISCONNECT_GRACE_MS = 3000;
/** How long an outage must last, foreground, before it is called a lost server rather than a reconnect (spec/12 § Server lost). */
export const SERVER_LOST_MS = 60_000;

const outage = () => useOutageStore.getState();

export function registerOutage(conn: Connection): void {
  let state: LinkState | null = null;
  let active = false;
  let outageTimer: ReturnType<typeof setTimeout> | null = null;
  let lostTimer: ReturnType<typeof setTimeout> | null = null;
  let stopActive: (() => void) | null = null;

  const stillDown = (): boolean => active && state !== 'connected';

  /** Start the grace if the app is on screen and it is not already running or spent; backgrounded, the resume arms it afresh. */
  const arm = (): void => {
    if (!active || outageTimer !== null || outage().outageVisible) return;
    outageTimer = setTimeout(() => {
      outageTimer = null;
      if (!stillDown()) return;
      outage().set({ outageVisible: true, serverLost: false });
      lostTimer = setTimeout(() => {
        lostTimer = null;
        if (stillDown()) outage().set({ outageVisible: true, serverLost: true });
      }, SERVER_LOST_MS - DISCONNECT_GRACE_MS);
    }, DISCONNECT_GRACE_MS);
  };

  const clear = (): void => {
    if (outageTimer !== null) clearTimeout(outageTimer);
    if (lostTimer !== null) clearTimeout(lostTimer);
    outageTimer = null;
    lostTimer = null;
    outage().set({ outageVisible: false, serverLost: false });
  };

  conn.onLink({
    started() {
      const platform = connectionPlatform();
      active = platform.appActive.isActive();
      stopActive = platform.appActive.subscribe((now) => {
        active = now;
        if (!now) clear();
        else if (state !== null && state !== 'connected') arm();
      });
    },
    state(next) {
      state = next;
      if (next === 'reconnecting') arm();
      else clear();
    },
    stopped() {
      stopActive?.();
      stopActive = null;
      clear();
    },
  });
}
