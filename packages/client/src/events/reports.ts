// Owns the open reports: `reports.state` is the server's whole say (spec/01 § Reports).

import type { Connection } from '../connection/connection.js';
import { useReportsStore } from '../stores/reportsStore.js';

export function registerReportEvents(conn: Connection): void {
  conn.own('reports.state', (event) => useReportsStore.getState().apply(event));
}
