// The one write path. An action builds the next layout with pure ops; `commit` settles it:
// history forgets what no longer exists, records the new selection, and a workspace
// nobody needs is dropped. Back and Forward step the cursor.
import { forget, record, selectionOf } from './history.js';
import { groupShowing } from './select.js';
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
  const alive = (e: { workspaceId: string; tabId: string }): boolean =>
    next.workspaces[e.workspaceId]?.tabs.some((t) => t.id === e.tabId) ?? false;
  const forgotten = forget(next.history, alive);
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
  const workspace = layout.workspaces[entry.workspaceId];
  if (!workspace?.tabs.some((t) => t.id === entry.tabId))
    throw new Error(`History entry points at a tab that is gone: ${entry.tabId}`);
  const shown = groupShowing(layout, workspace.id);
  const groupId =
    shown?.id ?? (findGroup(layout.root, entry.groupId) ? entry.groupId : layout.focusedGroupId);
  const restored = navigateTab(
    activate(
      shown ? { ...layout, focusedGroupId: groupId } : show(layout, groupId, workspace),
      workspace.id,
      entry.tabId,
    ),
    entry.tabId,
    entry.ref,
  );
  return { ...restored, history: { ...layout.history, at: layout.history.at + delta } };
}
