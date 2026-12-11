// Entry point for the patch-server process.

import { loadConfig } from './config.js';
import { EXIT_MOVE_REFUSED, MoveRefusal, startServer } from './start.js';

startServer(loadConfig()).catch((err: unknown) => {
  if (err instanceof MoveRefusal) {
    console.error(`[patch-server] refusing to start: ${err.message}`);
    process.exit(EXIT_MOVE_REFUSED);
  }
  console.error('[patch-server] fatal:', err);
  process.exit(1);
});
