// The tabs of one workspace shown side by side. A split is a tree whose leaves are tabs; a tab is in
// at most one, its members sit together in the row, and showing any member shows them all.
import {
  newWorkspace as baseWorkspace,
  withTab as insertTab,
  withoutTab as removeTab,
} from '@patch/client';
import { findLeaf, leavesOf, removeLeaf, splitLeaf } from './tree.js';
import type { Edge, Node, Pane, Ref, Split, Tab, Workspace } from './types.js';

const pane = (tabId: string): Pane => ({ type: 'pane', id: tabId });

export const newWorkspace = (subject: Ref, tab?: Tab): Workspace => ({
  ...baseWorkspace<Ref>(subject, tab),
  splits: [],
});

export const splitWith = (workspace: Workspace, tabId: string): Split<Pane> | undefined =>
  workspace.splits.find((s) => findLeaf(s, tabId));

/** What the workspace puts on screen: the split its active tab is in, else that tab alone. */
export const shownPanes = (workspace: Workspace): Node<Pane> =>
  splitWith(workspace, workspace.activeId) ?? pane(workspace.activeId);

/** The tabs that show whenever `tabId` does, itself included, in reading order. */
export const joinedTabs = (workspace: Workspace, tabId: string): Tab[] =>
  leavesOf(splitWith(workspace, tabId) ?? pane(tabId)).map(
    (p) => workspace.tabs.find((t) => t.id === p.id)!,
  );

export const shownTabs = (workspace: Workspace): Tab[] => joinedTabs(workspace, workspace.activeId);

/** The row's tabs in order, those of a split together where its first one is. The subject tab leads its own. */
export function rowUnits(workspace: Workspace): Tab[][] {
  const subject = workspace.tabs[0]!;
  const placed = new Set<Tab>();
  return workspace.tabs.flatMap((tab) => {
    if (placed.has(tab)) return [];
    const joined = joinedTabs(workspace, tab.id);
    const unit = joined.includes(subject)
      ? [subject, ...joined.filter((t) => t !== subject)]
      : joined;
    unit.forEach((t) => placed.add(t));
    return [unit];
  });
}

const gather = (workspace: Workspace): Workspace => ({
  ...workspace,
  tabs: rowUnits(workspace).flat(),
});

export const withTab = (workspace: Workspace, tab: Tab, index: number): Workspace =>
  gather(insertTab(workspace, tab, index));

const leave = (workspace: Workspace, tabId: string): Workspace => ({
  ...workspace,
  splits: workspace.splits.flatMap((s) => {
    const left = removeLeaf<Pane>(s, tabId);
    return left?.type === 'split' ? [left] : [];
  }),
});

/** What takes a tab's place on screen: its neighbour in the split, else in the row. */
function successor(workspace: Workspace, tabId: string): string | undefined {
  const joined = joinedTabs(workspace, tabId);
  const from = joined.length > 1 ? joined : workspace.tabs;
  const i = from.findIndex((t) => t.id === tabId);
  return (from[i + 1] ?? from[i - 1])?.id;
}

/** Remove a tab; if it was active its successor is. */
export function withoutTab(workspace: Workspace, tabId: string): Workspace {
  const next = successor(workspace, tabId);
  const rest = leave(removeTab(workspace, tabId), tabId);
  return workspace.activeId === tabId && next !== undefined ? { ...rest, activeId: next } : rest;
}

/**
 * Show `tab` on `edge` of the pane showing `atId`, and make it active. It leaves the split it was in; one
 * the workspace does not hold joins it. Dropped on its own pane, it splits with whatever takes its place.
 */
export function splitTab(workspace: Workspace, tab: Tab, atId: string, edge: Edge): Workspace {
  const target = atId === tab.id ? successor(workspace, tab.id) : atId;
  if (target === undefined) return { ...workspace, activeId: tab.id };
  const at = workspace.tabs.findIndex((t) => t.id === target);
  const held = workspace.tabs.some((t) => t.id === tab.id)
    ? leave(workspace, tab.id)
    : insertTab(workspace, tab, at + 1);
  const before = splitWith(held, target);
  const after = splitLeaf<Pane>(before ?? pane(target), target, edge, pane(tab.id));
  return gather({
    ...held,
    activeId: tab.id,
    splits: [...held.splits.filter((s) => s !== before), after],
  });
}
