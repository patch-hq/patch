// Owns redelivery: what was sent and not yet acknowledged is sent again whenever the link or a host comes back.

import type { Connection } from '@patch/client';
import { callCommands } from '../lib/callCommands.js';
import { outbox } from '../lib/outbox.js';
import { permissionDeliveryTracker } from '../lib/permissionDeliveryTracker.js';
import { hostReturned } from './presenceEvents.js';

export function registerDeliveryEvents(conn: Connection): void {
  // The server's surface-to-host buffer is gone across a restart, so every still-pending input is sent again (same localId; the host dedups).
  const redeliver = (): void => {
    outbox.reconnected();
    permissionDeliveryTracker.onReconnect();
    callCommands.onReconnect();
  };
  conn.onLink({
    authenticated: redeliver,
    // The turns outlive the socket in the outbox; only the delivery timers are dropped.
    stopped: () => {
      permissionDeliveryTracker.reset();
      callCommands.reset();
    },
  });
  // A copy lost to a flap when the host's buffer flushed would never arrive.
  conn.listen(hostReturned, redeliver);
}
