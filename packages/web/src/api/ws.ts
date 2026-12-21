// The surface's one connection, set by whichever shell starts it so leaf routes that were not handed the
// socket (Settings, Menubar) can still emit surface-to-host events. Sending with none throws.

import type { Connection } from '@patch/client';

let activeWs: Connection | null = null;

export function setActiveWs(ws: Connection | null): void {
  activeWs = ws;
}

export function getActiveWs(): Connection | null {
  return activeWs;
}
