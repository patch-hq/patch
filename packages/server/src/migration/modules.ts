// The modules a database's workers load to run the import, its verification and the export.

import { RECORD_MODULES } from '../record-modules.js';

const ext = import.meta.url.slice(import.meta.url.lastIndexOf('.'));

export const MIGRATION_MODULES = [
  ...RECORD_MODULES,
  ...['ops', 'read-ops'].map((name) => new URL(`./${name}${ext}`, import.meta.url).href),
];
