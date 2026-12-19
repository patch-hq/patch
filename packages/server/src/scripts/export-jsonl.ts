// Rollback: writes what the database holds that the old chat files do not back into them, so the build that
// reads them sees every chat as it stands. Stop the server first.
//   tsx src/scripts/export-jsonl.ts <account dir>

import { join } from 'node:path';
import { Database } from '../db/database.js';
import { MIGRATION_MODULES } from '../migration/modules.js';
import { exportJsonl } from '../migration/export.js';

const accountDir = process.argv[2];
if (!accountDir) {
  console.error('usage: export-jsonl <account dir>');
  process.exit(2);
}
const db = await Database.open({
  path: join(accountDir, 'patch.db'),
  modules: MIGRATION_MODULES,
  onFatal: (error) => {
    throw error;
  },
});
try {
  console.log(await exportJsonl(db, join(accountDir, 'chat-logs')));
} finally {
  await db.close();
}
