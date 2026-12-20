// The jobs-list read cache (spec/14 § Jobs view — instant open). A mirror of the last
// `GET /api/jobs` answer, painted as the list's first render so it never shows "Loading…" after the
// first visit. The list still refetches and replaces it wholesale; the cache is never a source of
// truth. Unreadable content is reported and dropped, not silently ignored.

import { platform } from '../platform.js';

/** Also removed on sign-out: the cache belongs to the signed-in account. */
export const JOBS_CACHE_KEY = 'patch.jobsList.v1';

export function loadCachedJobs<T>(): T[] | undefined {
  const { storage } = platform();
  const raw = storage.getString(JOBS_CACHE_KEY);
  if (raw === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('cached jobs list is not an array');
    return parsed as T[];
  } catch (e) {
    storage.remove(JOBS_CACHE_KEY);
    console.error(`jobs cache unreadable: ${(e as Error).message}`);
    return undefined;
  }
}

export function saveCachedJobs(jobs: unknown[]): void {
  platform().storage.set(JOBS_CACHE_KEY, JSON.stringify(jobs));
}
