// Owns redelivery: what was sent and not yet acknowledged is sent again whenever the link or a host comes back.

import type { Connection } from '@patch/client';
import { callCommands } from '../lib/callCommands';
import { outbox } from '../lib/outbox';
import { permissionDeliveryTracker } from '../lib/permissionDeliveryTracker';
import { hostReturned } from './presenceEvents';

export function registerDeliveryEvents(conn: Connection): void {
  // The server's surface-to-host buffer is gone across a restart, so every still-pending input is sent again (same localId; the host dedups).
  const redeliver = (): void => {
    outbox.reconnected();
    permissionDeliveryTracker.onReconnect();
    callCommands.onReconnect();
  };
  conn.onLink({
    authenticated: redeliver,
    stopped: () => {
      permissionDeliveryTracker.reset();
      callCommands.reset();
    },
  });
  conn.listen(hostReturned, redeliver);
}
