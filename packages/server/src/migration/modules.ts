// The modules a database's workers load to run the import, its verification and the export.

import { moduleUrls } from '../db/module-url.js';
import { RECORD_MODULES } from '../record-modules.js';

export const MIGRATION_MODULES = [
  ...RECORD_MODULES,
  ...moduleUrls(import.meta.dirname, import.meta.filename, ['ops', 'read-ops']),
];
