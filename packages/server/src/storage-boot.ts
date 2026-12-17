// What to do about an account's old jsonl store before the server serves anything. The one place that knows
// the old store exists: everything after this reads the database.

import type { Logger } from 'pino';
import { isCutOver, Migration, type CutoverHooks } from './migration/migration.js';
import type { Store } from './store.js';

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
  opts: { accountDir: string; logger: Logger },
): Promise<void> {
  if (await isCutOver(store.db)) return;
  const result = await new Migration({
    db: store.db,
    accountDir: opts.accountDir,
    logger: opts.logger.child({ component: 'migration' }),
    hooks: NOTHING_ELSE_WRITES,
  }).run();
  if (result.phase !== 'done') {
    throw new Error(`records did not migrate: ${result.problems.slice(0, 5).join('; ')}`);
  }
}
