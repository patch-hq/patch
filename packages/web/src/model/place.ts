// Where an open lands: one pure function from (layout, ref, intent) to the next layout.
// Rows follow docs/plans/tabs-workspaces.md §6 and §16.
import { activeTab, focusedGroup, focusedWorkspace } from './select.js';
import { newTab } from '@patch/client';
import { refKey, sameRef } from './tab.js';
import { newGroup, rightNeighbour, splitGroup } from './tree.js';
import type { Edge, Layout, Ref, Tab, Workspace } from './types.js';
import {
  activate,
  addTab,
  fileTabs,
  findSubject,
  homeOf,
  navigateTab,
  put,
  reveal,
  show,
  showing,
  workspaceFor,
} from './workspace.js';

export type Intent =
  | 'open'
  | 'add'
  | 'group'
  | 'beside'
  | 'window'
  | { type: 'drop-tab'; groupId: string; index: number }
  | { type: 'drop-edge'; groupId: string; edge: Edge };

/** Make the focused workspace show `ref`: its subject tab, the tab already on it, or the active tab navigated to it. */
function showRef(layout: Layout, ref: Ref, seq?: number): Layout {
  const workspace = focusedWorkspace(layout);
  if (refKey(ref) === refKey(workspace.subject)) {
    const tab = workspace.tabs[0]!;
    if (sameRef(tab.ref, ref) && seq === undefined) return layout;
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

function splitTo(layout: Layout, workspace: Workspace, groupId: string, edge: Edge): Layout {
  const created = newGroup(workspace.id);
  return {
    ...put(layout, workspace),
    root: splitGroup(layout.root, groupId, edge, created),
    focusedGroupId: created.id,
  };
}

/** A new group beside `groupId` whose subject is `tab`'s ref, on its workspace when it has one (shown or parked), else on a new one with `tab` as its subject tab; a group already showing the ref is focused instead. */
export function group(layout: Layout, tab: Tab, groupId: string, edge: Edge, seq?: number): Layout {
  const shown = showing(layout, tab.ref);
  if (shown) return showRef({ ...layout, focusedGroupId: shown.id }, tab.ref, seq);
  return showRef(splitTo(layout, workspaceFor(layout, tab.ref, tab), groupId, edge), tab.ref, seq);
}

/** Show `ref` in the group right of the focused one (a new one if there is none), leaving focus where it was. */
function beside(layout: Layout, ref: Ref, seq?: number): Layout {
  const subject = findSubject(layout, ref) ? ref : homeOf(ref);
  if (showing(layout, subject)) return layout;
  const from = layout.focusedGroupId;
  const workspace = workspaceFor(layout, subject);
  const neighbour = rightNeighbour(layout.root, from);
  const shown = neighbour
    ? show(layout, neighbour.id, workspace)
    : splitTo(layout, workspace, from, 'right');
  return { ...showRef(shown, ref, seq), focusedGroupId: from };
}

/** `seq` is a chat's one-shot jump target; it lands on whichever tab ends up showing the ref. A `window` intent changes nothing: the caller opens the window. */
export function place(layout: Layout, ref: Ref, intent: Intent, seq?: number): Layout {
  if (typeof intent === 'object') {
    return intent.type === 'drop-tab'
      ? addTab(layout, intent.groupId, ref, seq, intent.index)
      : group(layout, newTab(ref), intent.groupId, intent.edge, seq);
  }
  switch (intent) {
    case 'open':
      return open(layout, ref, seq);
    case 'add':
      return addTab(layout, focusedGroup(layout).id, ref, seq);
    case 'group':
      return group(layout, newTab(ref), layout.focusedGroupId, 'right', seq);
    case 'beside':
      return beside(layout, ref, seq);
    case 'window':
      return layout;
  }
}
