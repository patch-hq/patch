// Remembered open/closed state of the collapsible sections of the Chats tab's
// Tasks grouping and the Jobs screen (spec/15 § Tasks grouping, § Jobs screen). Persisted in MMKV — the same store the credential and
// the last-used skill live in — so a section the user opened stays open across
// launches. One boolean key per section; no key yet means the section has never
// been toggled, and the caller's spec default applies.

import { store } from './credential';

export type CollapsibleSection =
  | 'jobsExpired'
  | 'jobsArchived'
  | 'unsortedTasks'
  | `area:${string}`;

const SECTION_OPEN_PREFIX = 'patch.chats.sectionOpen:';

/** Whether `section` is expanded — the stored choice, else `initial`. */
export function getSectionOpen(section: CollapsibleSection, initial: boolean): boolean {
  const v = store().getBoolean(SECTION_OPEN_PREFIX + section);
  return v === undefined ? initial : v;
}

export function setSectionOpen(section: CollapsibleSection, open: boolean): void {
  store().set(SECTION_OPEN_PREFIX + section, open);
}
