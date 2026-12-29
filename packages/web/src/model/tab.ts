import { KINDS, fieldNames, idFieldNames, type Ref, type Tab } from './types.js';

/** Identity of a ref: kind plus its `id` fields. Two refs with the same key are the same page. */
export function refKey(ref: Ref): string {
  const values = idFieldNames(ref.kind).map((f) => (ref as Record<string, unknown>)[f] ?? null);
  return JSON.stringify([ref.kind, ...values]);
}

/** The subject a ref belongs to: what the sidebar lights and where an Open of it lands. */
export function homeOf(ref: Ref): Ref {
  const home = KINDS[ref.kind].home;
  if (home === 'self') return ref;
  if (home === 'chat') return { kind: 'chat', chatId: (ref as { chatId: string }).chatId };
  return { kind: home };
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
