// Where an open lands: one pure function from (layout, ref, intent) to the next layout.
// Rows follow docs/plans/tabs-workspaces.md §6 and §16.
import {
  activeTab,
  focusedGroup,
  focusedSubject,
  focusedWorkspace,
  groupShowing,
  workspaceOfTab,
} from './select.js';
import { newTab } from '@patch/client';
import { shownPanes, splitTab } from './splits.js';
import { homeOf, refKey, sameRef } from './tab.js';
import { newGroup, rightNeighbour, splitLeaf } from './tree.js';
import type { Edge, Layout, Ref, Tab, Workspace } from './types.js';
import {
  activate,
  addTab,
  aim,
  fileTabs,
  findSubject,
  focusShown,
  navigateTab,
  put,
  reveal,
  show,
  workspaceFor,
} from './workspace.js';

export type Intent =
  | 'open'
  | 'add'
  | 'group'
  | 'beside'
  | 'window'
  | { type: 'drop-tab'; groupId: string; index: number }
  | { type: 'split'; tabId: string; edge: Edge };

/** Make the focused workspace show `ref`: its subject tab, the tab already on it, or the active tab navigated to it. */
function showRef(layout: Layout, ref: Ref, seq?: number): Layout {
  const workspace = focusedWorkspace(layout);
  if (refKey(ref) === refKey(workspace.subject)) {
    const tab = workspace.tabs[0]!;
    const standing = refKey(focusedSubject(layout)) === refKey(ref);
    if (standing && sameRef(tab.ref, ref) && seq === undefined) return layout;
    return activate(navigateTab(layout, tab.id, ref, seq), workspace.id, tab.id);
  }
  const active = activeTab(workspace);
  const onIt = workspace.tabs.some((t) => refKey(t.ref) === refKey(ref));
  return onIt || active.dirty
    ? addTab(layout, layout.focusedGroupId, ref, seq)
    : navigateTab(layout, active.id, ref, seq);
}

/** Show a file in the focused group: the tab already on it, else the group's file tab, else a new tab. */
function openFile(layout: Layout, ref: Ref, seq?: number): Layout {
  const workspace = focusedWorkspace(layout);
  const active = activeTab(workspace);
  const files = fileTabs(workspace).filter((t) => !t.dirty);
  const reuse = files.find((t) => t.id === active.id) ?? files.at(-1);
  return !reuse || workspace.tabs.some((t) => refKey(t.ref) === refKey(ref))
    ? addTab(layout, layout.focusedGroupId, ref, seq)
    : activate(navigateTab(layout, reuse.id, ref, seq), workspace.id, reuse.id);
}

function open(layout: Layout, ref: Ref, seq?: number): Layout {
  if (ref.kind === 'file') return openFile(layout, ref, seq);
  const subject = findSubject(layout, ref) ? ref : homeOf(ref);
  return showRef(reveal(layout, subject), ref, seq);
}

/** A new focused group showing `workspace`, right of `groupId`. */
export function groupBeside(layout: Layout, workspace: Workspace, groupId: string): Layout {
  const created = newGroup(workspace.id);
  return {
    ...put(layout, workspace),
    root: splitLeaf(layout.root, groupId, 'right', created),
    focusedGroupId: created.id,
  };
}

/** A new group right of `groupId` whose subject is `tab`'s ref, on its workspace when it has one (shown or parked), else on a new one with `tab` as its subject tab; a ref already on screen is focused instead. */
export function group(layout: Layout, tab: Tab, groupId: string, seq?: number): Layout {
  const next =
    focusShown(layout, tab.ref) ?? groupBeside(layout, workspaceFor(layout, tab.ref, tab), groupId);
  return showRef(next, tab.ref, seq);
}

/** Show `ref` on `edge` of the pane showing `tabId`, inside its group: its tab there if it has one, else a new one. */
function split(layout: Layout, ref: Ref, tabId: string, edge: Edge, seq?: number): Layout {
  const workspace = workspaceOfTab(layout, tabId);
  if (!workspace) throw new Error(`Tab ${tabId} is not in the layout`);
  const held = workspace.tabs.find((t) => refKey(t.ref) === refKey(ref));
  const next = splitTab(workspace, held ?? newTab(ref), tabId, edge);
  const shown = put(layout, {
    ...next,
    tabs: next.tabs.map((t) => (t.id === next.activeId ? aim(t, ref, seq) : t)),
  });
  return { ...shown, focusedGroupId: groupShowing(layout, workspace.id)!.id };
}

/** Show `ref` right of the focused pane, in the pane or group already there, else by splitting; focus stays where it was. */
function beside(layout: Layout, ref: Ref, seq?: number): Layout {
  const subject = findSubject(layout, ref) ? ref : homeOf(ref);
  if (focusShown(layout, subject)) return layout;
  const { focusedGroupId } = layout;
  const from = focusedWorkspace(layout);
  const pane = rightNeighbour(shownPanes(from), from.activeId);
  const reusable =
    pane && !from.tabs.some((t) => (t.id === pane.id && t.dirty) || refKey(t.ref) === refKey(ref));
  if (reusable) return navigateTab(layout, pane.id, ref, seq);
  const neighbour = pane ? undefined : rightNeighbour(layout.root, focusedGroupId);
  const shown = neighbour
    ? showRef(show(layout, neighbour.id, workspaceFor(layout, subject)), ref, seq)
    : activate(split(layout, ref, from.activeId, 'right', seq), from.id, from.activeId);
  return { ...shown, focusedGroupId };
}

/** `seq` is a chat's one-shot jump target; it lands on whichever tab ends up showing the ref. A `window` intent changes nothing: the caller opens the window. */
export function place(layout: Layout, ref: Ref, intent: Intent, seq?: number): Layout {
  if (typeof intent === 'object') {
    return intent.type === 'drop-tab'
      ? addTab(layout, intent.groupId, ref, seq, intent.index)
      : split(layout, ref, intent.tabId, intent.edge, seq);
  }
  switch (intent) {
    case 'open':
      return open(layout, ref, seq);
    case 'add':
      return addTab(layout, focusedGroup(layout).id, ref, seq);
    case 'group':
      return group(layout, newTab(ref), layout.focusedGroupId, seq);
    case 'beside':
      return beside(layout, ref, seq);
    case 'window':
      return layout;
  }
}
