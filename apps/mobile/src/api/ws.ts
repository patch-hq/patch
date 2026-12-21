// The phone's one connection, created on first use and rebuilt after `resetWs()` (an account switch).

import type { Connection } from '@patch/client';
import { createMobileConnection } from '../connection';

let connection: Connection | null = null;

export function getWs(): Connection {
  connection ??= createMobileConnection();
  return connection;
}

export function resetWs(): void {
  connection?.close();
  connection = null;
}
