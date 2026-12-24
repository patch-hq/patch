// Everything an outside caller can make the collector hold, store or start, and
// how much of it. One table, so a limit is changed in one place.

/** One batch on the wire. */
export const MAX_BODY_BYTES = 16 * 1024;
/** Connections open at once; past it a new one is closed. */
export const MAX_CONNECTIONS = 200;
/** How long a caller has to send its headers, and its whole request. */
export const HEADERS_DEADLINE_MS = 5_000;
export const REQUEST_DEADLINE_MS = 10_000;
/** Batches taken in a minute from one address, and from everyone. */
export const BATCHES_PER_ADDRESS_PER_MINUTE = 30;
export const BATCHES_PER_MINUTE = 600;
/** The most one batch may say happened, of any one thing. */
export const MAX_COUNT = 1_000_000;
/** Engine names one batch may list. */
export const MAX_ENGINES_PER_BATCH = 32;
/** A batch may be dated this far past the collector's UTC day, for a clock that runs ahead. */
export const MAX_DAYS_AHEAD = 1;
/** Installs counted in one day; a batch from one more is refused. */
export const MAX_INSTALLS_PER_DAY = 20_000;
/** Versions, platforms and engines a day names; further ones are added up under `OTHER_KEY`. */
export const MAX_KEYS_PER_DAY = 200;
export const OTHER_KEY = 'other';
