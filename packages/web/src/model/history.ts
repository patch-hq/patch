// One app-wide Back/Forward list of selections, with a cursor.
import { activeTab, focusedWorkspace } from './select.js';
import { sameRef } from './tab.js';
import type { History, Layout, Ref, Scene, Selection } from './types.js';

export const HISTORY_CAP = 50;

export const selectionOf = (scene: Scene): Selection => ({
  groupId: scene.focusedGroupId,
  workspaceId: focusedWorkspace(scene).id,
  tabId: activeTab(focusedWorkspace(scene)).id,
  ref: activeTab(focusedWorkspace(scene)).ref,
});

/** A layout whose history starts here, with nothing closed yet. */
export const withHistory = (scene: Scene): Layout => ({
  ...scene,
  history: { entries: [selectionOf(scene)], at: 0 },
  closed: [],
});

const same = (a: Selection, b: Selection): boolean =>
  a.groupId === b.groupId &&
  a.workspaceId === b.workspaceId &&
  a.tabId === b.tabId &&
  sameRef(a.ref, b.ref);

/** Push `selection` after the cursor, dropping the forward part. Nothing when it is where we already are. */
export function record(history: History, selection: Selection): History {
  const current = history.entries[history.at];
  if (current && same(current, selection)) return history;
  const entries = [...history.entries.slice(0, history.at + 1), selection].slice(-HISTORY_CAP);
  return { entries, at: entries.length - 1 };
}

export const canGo = (history: History, delta: number): boolean =>
  history.entries[history.at + delta] !== undefined;

/** Drop entries that are not `alive`, and the repeats they leave side by side. */
export function forget(history: History, alive: (entry: Selection) => boolean): History {
  const entries: Selection[] = [];
  let at = -1;
  history.entries.forEach((entry, i) => {
    const last = entries.at(-1);
    if (alive(entry) && !(last && same(last, entry))) entries.push(entry);
    if (i <= history.at) at = entries.length - 1;
  });
  return { entries, at: Math.max(at, 0) };
}

/** A tab's ref changed in place (a draft became what it was a draft of): its entries follow, no new entry. */
export const retarget = (history: History, tabId: string, from: Ref, to: Ref): History => ({
  ...history,
  entries: history.entries.map((e) =>
    e.tabId === tabId && sameRef(e.ref, from) ? { ...e, ref: to } : e,
  ),
});
