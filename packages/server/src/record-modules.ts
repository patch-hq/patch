// The modules a database's workers load to serve the record and the roster.

import { moduleUrls } from './db/module-url.js';

export const RECORD_MODULES = moduleUrls(import.meta.dirname, import.meta.filename, [
  'record-apply',
  'record-read',
  'record-fork',
  'roster-ops',
]);
