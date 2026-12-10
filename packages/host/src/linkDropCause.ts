// Why did the server link drop? The socket only says "closed 1006"; the server's
// own planned close codes say more.

import { CLOSE_SERVER_RESTARTING } from '@patch/wire';

export type DropCause = 'server-restart' | 'unexplained';

export interface LinkDrop {
  /** ms-epoch the host noticed the drop. */
  at: number;
  cause: DropCause;
  /** The WebSocket close code (1006 = no close frame). */
  code: number;
}

/** WebSocket "going away" (1001) and the server's own restart code. */
const PLANNED_CLOSE_CODES: ReadonlySet<number> = new Set([1001, CLOSE_SERVER_RESTARTING]);

/** Decide the cause of a close: a planned server restart, else unexplained. */
export function classifyDrop(code: number, now: number = Date.now()): LinkDrop {
  if (PLANNED_CLOSE_CODES.has(code)) return { at: now, cause: 'server-restart', code };
  return { at: now, cause: 'unexplained', code };
}

/** The log line for a drop. */
export function describeDrop(drop: LinkDrop): string {
  return drop.cause === 'server-restart' ? 'server restarting (planned)' : 'unexplained drop';
}
