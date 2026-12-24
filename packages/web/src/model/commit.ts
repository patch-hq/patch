// The one write path. An action builds the next layout with pure ops; `commit` settles it:
// history forgets what no longer exists, records the new selection, and a workspace
// nobody needs is dropped. Back and Forward step the cursor.
import { forget, record, selectionOf } from './history.js';
import { groupShowing, reachable, workspaceOfTab } from './select.js';
import { sameRef } from './tab.js';
import type { Layout, Workspace } from './types.js';
import { activate, navigateTab, show } from './workspace.js';
import { findGroup } from './tree.js';

/** A lone subject tab still on its subject: nothing the user built. */
const bare = (w: Workspace): boolean => w.tabs.length === 1 && sameRef(w.tabs[0]!.ref, w.subject);

/** A workspace exists iff it is shown, was built up by the user, or Back can return to it. */
function collect(layout: Layout): Layout {
  const needed = new Set(layout.history.entries.map((e) => e.workspaceId));
  const workspaces = Object.fromEntries(
    Object.entries(layout.workspaces).filter(
      ([id, w]) => needed.has(id) || !bare(w) || groupShowing(layout, id),
    ),
  );
  return { ...layout, workspaces };
}

export function commit(next: Layout, recordSelection: boolean): Layout {
  const forgotten = forget(next.history, (e) => reachable(next, e));
  const history = recordSelection ? record(forgotten, selectionOf(next)) : forgotten;
  return collect({ ...next, history });
}

/** The selection `delta` steps away, if there is one. */
export const target = (layout: Layout, delta: number) =>
  layout.history.entries[layout.history.at + delta];

/** Restore the selection `delta` steps away: the same reveal as a click, then its tab and ref. */
export function go(layout: Layout, delta: number): Layout {
  const entry = target(layout, delta);
  if (!entry) throw new Error(`There is no history entry ${delta} away`);
  const gone = (): never => {
    throw new Error(`History entry points at a tab that is gone: ${entry.tabId}`);
  };
  const bring = (workspace: Workspace): Layout => {
    const shown = groupShowing(layout, workspace.id);
    if (shown) return { ...layout, focusedGroupId: shown.id };
    const back = findGroup(layout.root, entry.groupId) ? entry.groupId : layout.focusedGroupId;
    return show(layout, back, workspace);
  };
  const home = layout.workspaces[entry.workspaceId] ?? gone();
  const holder = workspaceOfTab(layout, entry.tabId) ?? gone();
  // A file tab may have moved on with its group: bringing the entry's workspace back carries it home,
  // unless it is in some other group, which is then the place to go.
  const returned = bring(home);
  const inHome = returned.workspaces[home.id]!.tabs.some((t) => t.id === entry.tabId);
  const [at, workspaceId] = inHome ? [returned, home.id] : [bring(holder), holder.id];
  const restored = navigateTab(activate(at, workspaceId, entry.tabId), entry.tabId, entry.ref);
  return { ...restored, history: { ...layout.history, at: layout.history.at + delta } };
}
