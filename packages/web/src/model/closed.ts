// The tabs the user closed, newest last, and putting the newest back (⌘⇧T).
import { groupBeside } from './place.js';
import { groupShowing, tabsOf } from './select.js';
import { splitWith, withTab } from './splits.js';
import { refKey } from './tab.js';
import { groupsOf, leavesOf } from './tree.js';
import type { Closed, Layout, Ref, Workspace } from './types.js';
import { put, show, workspaceFor } from './workspace.js';

export const CLOSED_CAP = 25;

/** `after` remembering what closing took from `workspace`, which is as it was in `before`. */
export function remember(before: Layout, workspace: Workspace, after: Layout): Layout {
  const open = new Set(tabsOf(after).map((t) => t.id));
  const tabs = workspace.tabs.flatMap(({ id, ref }, index) =>
    open.has(id) ? [] : [{ tab: { id, ref }, index }],
  );
  if (tabs.length === 0) return after;
  const entry: Closed = {
    subject: workspace.subject,
    tabs,
    activeId: workspace.activeId,
    splits: workspace.splits.filter((s) => leavesOf(s).every((p) => !open.has(p.id))),
    ownGroup: groupsOf(after.root).length < groupsOf(before.root).length,
  };
  return { ...after, closed: [...after.closed, entry].slice(-CLOSED_CAP) };
}

/** Drop the closed tabs whose ref is `gone`, and everything closed with a subject that is. */
export const forgetClosed = (closed: Closed[], gone: (ref: Ref) => boolean): Closed[] =>
  closed.flatMap((entry) => {
    if (gone(entry.subject)) return [];
    const tabs = entry.tabs.filter((t) => !gone(t.tab.ref));
    return tabs.length === 0 ? [] : [{ ...entry, tabs }];
  });

/** The closed tabs back in their subject's workspace, where they were in its row; a ref open there already is not added twice. */
function refill(workspace: Workspace, entry: Closed): Workspace {
  const on = (w: Workspace, ref: Ref) => w.tabs.find((t) => refKey(t.ref) === refKey(ref));
  const filled = entry.tabs.reduce(
    (w, { tab, index }) => (on(w, tab.ref) ? w : withTab(w, tab, index)),
    workspace,
  );
  const active = entry.tabs.find((t) => t.tab.id === entry.activeId) ?? entry.tabs.at(-1)!;
  const splits = entry.splits.filter((s) =>
    leavesOf(s).every((p) => filled.tabs.some((t) => t.id === p.id) && !splitWith(filled, p.id)),
  );
  return {
    ...filled,
    splits: [...filled.splits, ...splits],
    activeId: on(filled, active.tab.ref)!.id,
  };
}

/** Undo the last close: its tabs return to their workspace, in a group of their own if closing took the group. */
export function reopen(layout: Layout): Layout {
  const entry = layout.closed.at(-1);
  if (!entry) return layout;
  const rest = { ...layout, closed: layout.closed.slice(0, -1) };
  const first = entry.tabs[0]!;
  const subjectTab = first.index === 0 ? first.tab : undefined;
  const workspace = refill(workspaceFor(rest, entry.subject, subjectTab), entry);
  const shown = groupShowing(rest, workspace.id);
  if (shown) return { ...put(rest, workspace), focusedGroupId: shown.id };
  return entry.ownGroup
    ? groupBeside(rest, workspace, rest.focusedGroupId)
    : show(rest, rest.focusedGroupId, workspace);
}
