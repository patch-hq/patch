// Owns the account's list view: `list_view.updated` is the server's say, and a change made while the link was
// down is sent once it is back.

import type { Connection } from '../connection/connection.js';
import { useListViewStore } from '../stores/listViewStore.js';

export function registerListViewEvents(conn: Connection): void {
  conn.onLink({ authenticated: () => useListViewStore.getState().flush() });
  conn.own('list_view.updated', ({ type: _type, ...view }) =>
    useListViewStore.getState().apply(view),
  );
}
