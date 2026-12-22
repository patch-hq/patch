// Entry point for the patch-server process.

import { privateDir } from '@patch/wire/private-dir';
import { defaultServerHome, loadConfig } from './config.js';
import { EXIT_MOVE_REFUSED, MoveRefusal, startServer } from './start.js';

// Before anything is created: every file the server writes is its user's alone.
process.umask(0o077);
const config = loadConfig();
privateDir(defaultServerHome());
privateDir(config.dataDir);

startServer(config).catch((err: unknown) => {
  if (err instanceof MoveRefusal) {
    console.error(`[patch-server] refusing to start: ${err.message}`);
    process.exit(EXIT_MOVE_REFUSED);
  }
  console.error('[patch-server] fatal:', err);
  process.exit(1);
});
