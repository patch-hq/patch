// What a server answers while it migrates its records on first boot (`/api/healthz`, `/api/migration`, and
// `503 migrating` to everything else), and the one line every client shows for it.

export type MigrationPhase =
  | 'idle'
  | 'importing'
  | 'indexing'
  | 'verifying'
  | 'cutting-over'
  | 'done'
  | 'failed';

export interface MigratingStatus {
  phase: MigrationPhase;
  chatsDone: number;
  chatsTotal: number;
  bytesDone: number;
  bytesTotal: number;
  tick: number;
}

/** The gate's own `Retry-After`, which a client without the header (a socket upgrade, a health probe) honours too. */
export const MIGRATION_RETRY_SECONDS = 5;

/** The status in a migrating server's body (`{ migrating: {...} }`), or undefined for any other answer. */
export function readMigrating(body: unknown): MigratingStatus | undefined {
  if (typeof body !== 'object' || body === null || !('migrating' in body)) return undefined;
  const m = (body as { migrating: unknown }).migrating;
  if (typeof m !== 'object' || m === null) return undefined;
  const s = m as Record<string, unknown>;
  if (typeof s['phase'] !== 'string' || typeof s['chatsDone'] !== 'number') return undefined;
  if (typeof s['chatsTotal'] !== 'number') return undefined;
  return m as MigratingStatus;
}

/** How long to wait before asking again: the server's `Retry-After` seconds, else the gate's own interval. */
export function migrationRetryMs(retryAfter: string | null): number {
  const seconds = retryAfter === null ? NaN : Number(retryAfter);
  return (Number.isFinite(seconds) && seconds > 0 ? seconds : MIGRATION_RETRY_SECONDS) * 1000;
}

/** "Updating records · 4,210 of 18,691 chats"; just "Updating records" until the chats are counted. */
export function migratingLine(s: MigratingStatus): string {
  if (s.phase === 'failed') return 'Updating records failed';
  if (s.chatsTotal <= 0) return 'Updating records';
  const n = (v: number): string => v.toLocaleString('en-GB');
  return `Updating records · ${n(Math.min(s.chatsDone, s.chatsTotal))} of ${n(s.chatsTotal)} chats`;
}
