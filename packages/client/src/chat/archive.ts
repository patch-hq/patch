import { goalSetOpen } from '@patch/wire';
import type { ChatRow } from './row.js';

/** Whether archiving `rows` loses an open goal and its watches, so the user has to be asked first. */
export function archiveLosesGoal(rows: readonly (ChatRow | undefined)[]): boolean {
  return rows.some(
    (row) => row !== undefined && row.status !== 'archived' && goalSetOpen(row.goalSet),
  );
}
