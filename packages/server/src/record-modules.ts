// The modules a database's workers load to serve the record and the roster.

const ext = import.meta.url.slice(import.meta.url.lastIndexOf('.'));

export const RECORD_MODULES = ['record-apply', 'record-read', 'record-fork', 'roster-ops'].map(
  (name) => new URL(`./${name}${ext}`, import.meta.url).href,
);
