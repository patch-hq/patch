// A tab's own history: a browser-style list of refs with a cursor.
import { KINDS, fieldNames, idFieldNames, type Ref, type Tab } from './types.js';

export const HISTORY_CAP = 50;
export const PERSISTED_HISTORY = 20;

export function newTab(ref: Ref, id: string = crypto.randomUUID()): Tab {
  return { id, entries: [ref], at: 0 };
}

export const current = (tab: Tab): Ref => tab.entries[tab.at]!;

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

export const canBack = (tab: Tab): boolean => tab.at > 0;
export const canForward = (tab: Tab): boolean => tab.at < tab.entries.length - 1;

/** Navigate: drops forward entries, as a browser does. */
export function push(tab: Tab, ref: Ref): Tab {
  const entries = [...tab.entries.slice(0, tab.at + 1), ref].slice(-HISTORY_CAP);
  return { ...tab, entries, at: entries.length - 1 };
}

export function replace(tab: Tab, ref: Ref): Tab {
  return { ...tab, entries: tab.entries.map((e, i) => (i === tab.at ? ref : e)) };
}

export const back = (tab: Tab): Tab => (canBack(tab) ? { ...tab, at: tab.at - 1 } : tab);
export const forward = (tab: Tab): Tab => (canForward(tab) ? { ...tab, at: tab.at + 1 } : tab);

/** Drop history entries matching `gone`, and the repeat they leave behind. Null when the current entry matches: the tab itself is gone. */
export function prune(tab: Tab, gone: (ref: Ref) => boolean): Tab | null {
  if (gone(current(tab))) return null;
  if (!tab.entries.some(gone)) return tab;
  const entries: Ref[] = [];
  let at = 0;
  tab.entries.forEach((e, i) => {
    if (gone(e)) return;
    const last = entries.at(-1);
    if (last === undefined || !sameRef(last, e)) entries.push(e);
    if (i === tab.at) at = entries.length - 1;
  });
  return { ...tab, entries, at };
}

/** Clearing is always allowed: an editor's cleanup runs after its tab has navigated to a page that has no edits. */
export function setDirty(tab: Tab, dirty: boolean): Tab {
  const kind = current(tab).kind;
  if (dirty && !('dirtyAware' in KINDS[kind])) throw new Error(`A ${kind} tab cannot be dirty`);
  return { ...tab, dirty };
}

/** The tab as written to storage: bounded history, no transient state. */
export function forStorage(tab: Tab): Tab {
  const drop = Math.min(Math.max(0, tab.entries.length - PERSISTED_HISTORY), tab.at);
  return {
    id: tab.id,
    entries: tab.entries.slice(drop, drop + PERSISTED_HISTORY),
    at: tab.at - drop,
    ...(tab.pendingSeq !== undefined ? { pendingSeq: tab.pendingSeq } : {}),
  };
}
