import { KINDS, fieldNames, idFieldNames, type Ref, type Tab, type Workspace } from './types.js';

export function newTab(ref: Ref, id: string = crypto.randomUUID()): Tab {
  return { id, ref };
}

export function newWorkspace(subject: Ref, tab: Tab = newTab(subject)): Workspace {
  return { id: crypto.randomUUID(), subject, tabs: [tab], activeId: tab.id };
}

/** Identity of a ref: kind plus its `id` fields. Two refs with the same key are the same page. */
export function refKey(ref: Ref): string {
  const values = idFieldNames(ref.kind).map((f) => (ref as Record<string, unknown>)[f] ?? null);
  return JSON.stringify([ref.kind, ...values]);
}

/** Same page and same data. */
export const sameRef = (a: Ref, b: Ref): boolean =>
  a.kind === b.kind &&
  fieldNames(a.kind).every(
    (f) => (a as Record<string, unknown>)[f] === (b as Record<string, unknown>)[f],
  );

/** Clearing is always allowed: an editor's cleanup runs after its tab has navigated to a page that has no edits. */
export function setDirty(tab: Tab, dirty: boolean): Tab {
  const kind = tab.ref.kind;
  if (dirty && !('dirtyAware' in KINDS[kind])) throw new Error(`A ${kind} tab cannot be dirty`);
  return { ...tab, dirty };
}

/** A web tab's page title and icon, as the page last reported them. */
export const setPage = (tab: Tab, page: NonNullable<Tab['page']>): Tab => ({ ...tab, page });
