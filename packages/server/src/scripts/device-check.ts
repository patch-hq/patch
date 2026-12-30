// `patch-server device-check reset`: forget every device that can approve, so the next one sets itself up
// (spec/10 § Device check). It needs the machine's administrator, through sudo unless run by root.

import { join } from 'node:path';
import { defaultServerHome } from '../config.js';
import { resetDeviceCheck } from '../check/reset.js';

if (process.argv[2] !== 'reset') {
  process.stderr.write('usage: patch-server device-check reset\n');
  process.exit(2);
}
try {
  await resetDeviceCheck({
    dataDir: process.env['PATCH_DATA_DIR'] ?? join(defaultServerHome(), 'data'),
  });
  process.stdout.write('Every device was forgotten. The next one to approve sets itself up.\n');
} catch (err) {
  process.stderr.write(`patch-server device-check: ${(err as Error).message}\n`);
  process.exit(1);
}
