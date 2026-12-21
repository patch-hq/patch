// Asks a server that will not connect whether it is migrating its records. Unauthenticated: the gate answers
// /api/healthz with its progress before anything else works.
import { readMigrating, type MigratingStatus } from '@patch/wire';
import { platform } from '../platform.js';

/** One probe: the migration's status and the server's `Retry-After`, or null when it is not migrating. */
export async function probeMigration(): Promise<{
  status: MigratingStatus;
  retryAfter: string | null;
} | null> {
  try {
    const res = await fetch(platform().serverUrl('/api/healthz'));
    const status = readMigrating(await res.json());
    return status ? { status, retryAfter: res.headers.get('retry-after') } : null;
  } catch {
    // Unreachable is not migrating; the offline banner already says the server is not answering.
    return null;
  }
}
