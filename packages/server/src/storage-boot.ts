// What to do about an account's old jsonl store before the server serves anything. The one place that knows
// the old store exists: everything after this reads the database.

import type { Logger } from 'pino';
import {
  isCutOver,
  Migration,
  type CutoverHooks,
  type MigrationProgress,
} from './migration/migration.js';
import type { Store } from './store.js';

const PROGRESS_EVERY_MS = 1000;

/** Nothing else is running yet, so there is nothing to pause, resume or hand over. */
const NOTHING_ELSE_WRITES: CutoverHooks = {
  pause: async () => undefined,
  commit: async () => undefined,
  abort: async () => undefined,
};

/**
 * Brings the account onto the database: a no-op once it has cut over or on a new install, otherwise the import
 * runs to completion here. A record that does not verify throws, so the server does not start on a half-moved one.
 */
export async function settleCutover(
  store: Store,
  opts: {
    accountDir: string;
    logger: Logger;
    /** Told how far the import has got, about once a second, while it runs (what the listening gate reports). */
    onProgress?: (progress: MigrationProgress) => void;
  },
): Promise<void> {
  if (await isCutOver(store.db)) return;
  const migration = new Migration({
    db: store.db,
    accountDir: opts.accountDir,
    logger: opts.logger.child({ component: 'migration' }),
    hooks: NOTHING_ELSE_WRITES,
  });
  const report = (): void => opts.onProgress?.(migration.progress());
  report();
  const timer = setInterval(report, PROGRESS_EVERY_MS);
  let result: MigrationProgress;
  try {
    result = await migration.run();
  } finally {
    clearInterval(timer);
  }
  report();
  if (result.phase !== 'done') {
    throw new Error(`records did not migrate: ${result.problems.slice(0, 5).join('; ')}`);
  }
}
