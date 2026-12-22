// `patch-server local-secret` prints the server's local-admin secret, for a
// program on this machine that makes the server's account (the desktop app's
// own server, `patch auth bootstrap`). Being able to run this is the proof.

import { join } from 'node:path';
import { defaultServerHome } from '../config.js';
import { readLocalAdminToken } from '../local-admin.js';

try {
  const dataDir = process.env['PATCH_DATA_DIR'] ?? join(defaultServerHome(), 'data');
  process.stdout.write(`${readLocalAdminToken(dataDir)}\n`);
} catch (e) {
  process.stderr.write(`patch-server local-secret: ${(e as Error).message}\n`);
  process.exit(1);
}
