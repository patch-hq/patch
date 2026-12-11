// Remembered open/closed state of the Chats tab's collapsible sections
// (spec/15 ## Chats tab). Persisted in MMKV — the same store the credential and
// the last-used skill live in — so a section the user opened stays open across
// launches. One boolean key per section; no key yet means the section has never
// been toggled, and the caller's spec default applies.

import { store } from './credential';

export type CollapsibleSection =
  | 'hidden'
  | 'snoozed'
  | 'archived'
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

/** The stored choice for `section`, or undefined when it was never toggled. */
export function getStoredSectionOpen(section: CollapsibleSection): boolean | undefined {
  return store().getBoolean(SECTION_OPEN_PREFIX + section);
}
