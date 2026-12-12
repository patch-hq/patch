// Closing and moving. The subject tab is permanent: closing it closes the group and
// discards the workspace, and it never moves.
import { forget } from './history.js';
import { groupShowing, workspaceOf, workspaceOfTab } from './select.js';
import { newWorkspace, refKey } from './tab.js';
import { findGroup, groupsOf, newGroup, removeGroup, splitGroup } from './tree.js';
import type { Edge, Layout, Ref } from './types.js';
import { findSubject, newDraft, put, withTab, withoutTab } from './workspace.js';

export type MoveTarget = { groupId: string; index: number } | { groupId: string; edge: Edge };

const without = <T>(record: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));

/** Close a group and discard its workspace. Focus goes to the group that took its place; the last group becomes a new draft. */
export function closeGroup(layout: Layout, groupId: string): Layout {
  const group = findGroup(layout.root, groupId);
  if (!group) throw new Error(`Group ${groupId} is not in the layout`);
  const workspaces = without(layout.workspaces, group.workspaceId);
  const at = groupsOf(layout.root).findIndex((g) => g.id === groupId);
  const root = removeGroup(layout.root, groupId);
  if (root === null) {
    const draft = newWorkspace(newDraft());
    const fresh = newGroup(draft.id);
    return {
      ...layout,
      root: fresh,
      focusedGroupId: fresh.id,
      workspaces: { ...workspaces, [draft.id]: draft },
    };
  }
  const groups = groupsOf(root);
  const focusedGroupId =
    layout.focusedGroupId === groupId
      ? groups[Math.min(at, groups.length - 1)]!.id
      : layout.focusedGroupId;
  return { ...layout, root, focusedGroupId, workspaces };
}

function closeTab(layout: Layout, tabId: string): Layout {
  const workspace = workspaceOfTab(layout, tabId);
  if (!workspace) return layout;
  if (workspace.tabs[0]!.id !== tabId) return put(layout, withoutTab(workspace, tabId));
  const group = groupShowing(layout, workspace.id);
  return group
    ? closeGroup(layout, group.id)
    : { ...layout, workspaces: without(layout.workspaces, workspace.id) };
}

/** A tab already gone with its workspace earlier in the batch is skipped. */
export const closeTabs = (layout: Layout, tabIds: string[]): Layout =>
  tabIds.reduce(closeTab, layout);

/** Close every tab but `tabId` and the subject tab. */
export function closeOthers(layout: Layout, tabId: string): Layout {
  const workspace = workspaceOfTab(layout, tabId);
  if (!workspace) throw new Error(`Tab ${tabId} is not in the layout`);
  const keep = new Set([workspace.tabs[0]!.id, tabId]);
  const next = put(layout, {
    ...workspace,
    tabs: workspace.tabs.filter((t) => keep.has(t.id)),
    activeId: tabId,
  });
  const group = groupShowing(layout, workspace.id);
  return group ? { ...next, focusedGroupId: group.id } : next;
}

/** Close tabs (and so workspaces) whose ref matches, and forget matching history entries. */
export function closeWhere(layout: Layout, gone: (ref: Ref) => boolean): Layout {
  const ids = Object.values(layout.workspaces).flatMap((w) =>
    w.tabs.filter((t, i) => gone(t.ref) || (i === 0 && gone(w.subject))).map((t) => t.id),
  );
  const closed = closeTabs(layout, ids);
  return { ...closed, history: forget(closed.history, (e) => !gone(e.ref)) };
}

/** Reorder in a workspace, move to another group's workspace, or split into a new group whose subject is the tab. */
export function moveTab(layout: Layout, tabId: string, target: MoveTarget): Layout {
  const from = workspaceOfTab(layout, tabId);
  const tab = from?.tabs.find((t) => t.id === tabId);
  if (!from || !tab) throw new Error(`Cannot move tab ${tabId}: it is not in the layout`);
  if (tab.id === from.tabs[0]!.id) throw new Error('The subject tab cannot move');
  if ('edge' in target) {
    if (findSubject(layout, tab.ref)) throw new Error(`${refKey(tab.ref)} already has a workspace`);
    const moved = newWorkspace(tab.ref, tab);
    const group = newGroup(moved.id);
    return {
      ...put(put(layout, withoutTab(from, tabId)), moved),
      root: splitGroup(layout.root, target.groupId, target.edge, group),
      focusedGroupId: group.id,
    };
  }
  const to = workspaceOf(layout, findGroup(layout.root, target.groupId)!);
  const shift = from.id === to.id && from.tabs.indexOf(tab) < target.index ? 1 : 0;
  const rest = withoutTab(from, tabId);
  const dest = from.id === to.id ? rest : to;
  const twin = dest.tabs.find((t) => refKey(t.ref) === refKey(tab.ref));
  const placed = twin ? { ...dest, activeId: twin.id } : withTab(dest, tab, target.index - shift);
  return { ...put(put(layout, rest), placed), focusedGroupId: target.groupId };
}
