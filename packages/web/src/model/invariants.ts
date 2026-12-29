// The facts every layout must hold (docs/plans/tabs-workspaces.md §3). Pure ops keep
// them; decode and the property test check them.
import { groupsOf, leavesOf } from './tree.js';
import { reachable } from './select.js';
import { refKey } from './tab.js';
import type { Layout } from './types.js';

/** The first broken fact, or undefined. */
export function violation(layout: Layout): string | undefined {
  const groups = groupsOf(layout.root);
  if (!groups.some((g) => g.id === layout.focusedGroupId))
    return 'the focused group is not in the tree';
  const shown = new Set<string>();
  for (const g of groups) {
    if (!layout.workspaces[g.workspaceId]) return `group ${g.id} shows a missing workspace`;
    if (shown.has(g.workspaceId)) return `workspace ${g.workspaceId} is shown twice`;
    shown.add(g.workspaceId);
  }
  const subjects = new Set<string>();
  const tabIds = new Set<string>();
  for (const w of Object.values(layout.workspaces)) {
    const key = refKey(w.subject);
    if (subjects.has(key)) return `two workspaces for ${key}`;
    subjects.add(key);
    if (w.tabs.length === 0) return `workspace ${w.id} has no tabs`;
    if (!w.tabs.some((t) => t.id === w.activeId)) return `workspace ${w.id} has no active tab`;
    for (const t of w.tabs) {
      if (tabIds.has(t.id)) return `tab ${t.id} is in two places`;
      tabIds.add(t.id);
    }
    const panes = w.splits.flatMap((s) => leavesOf(s).map((p) => p.id));
    if (new Set(panes).size !== panes.length) return `workspace ${w.id} splits a tab twice`;
    if (panes.some((id) => !w.tabs.some((t) => t.id === id)))
      return `workspace ${w.id} splits a missing tab`;
  }
  const { entries, at } = layout.history;
  if (entries.length === 0 || !Number.isInteger(at) || at < 0 || at >= entries.length)
    return 'the history cursor is outside the history';
  const gone = entries.find((e) => !reachable(layout, e));
  return gone && `history points at a missing tab ${gone.tabId}`;
}
