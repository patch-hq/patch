import type { SettingEntry } from '../types.js';

/** Keeps each id a literal type while checking every value is an entry. */
export function satisfiesEntries<T extends Record<string, SettingEntry>>(entries: T): T {
  return entries;
}
