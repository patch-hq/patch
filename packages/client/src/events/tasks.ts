// Owns the tasks list: `tasks.state` is the server's whole say, and a refusal unsticks a sent tick.

import type { Connection } from '../connection/connection.js';
import { hostRefused } from '../chat/stream.js';
import { useTasksStore } from '../stores/tasksStore.js';

export function registerTaskEvents(conn: Connection): void {
  conn.own('tasks.state', (event) => useTasksStore.getState().apply(event));
  conn.listen(hostRefused, () => useTasksStore.getState().serverRefused());
}
