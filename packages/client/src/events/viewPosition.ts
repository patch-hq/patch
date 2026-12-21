// Owns where the user last was, on whichever surface. The position sent right after `auth.ok` is a
// snapshot of something that may have happened while the socket was down, not a live move.

import type { Connection } from '../connection/connection.js';
import { useRemotePositionStore } from '../stores/remotePositionStore.js';

export function registerViewPositionEvents(conn: Connection): void {
  let snapshotDue = false;
  conn.onLink({ authenticated: () => (snapshotDue = true) });
  conn.own('view_position.updated', ({ type: _type, ...position }) => {
    useRemotePositionStore.setState({ remote: { ...position, snapshot: snapshotDue } });
    snapshotDue = false;
  });
}
