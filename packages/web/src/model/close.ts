// Closing and moving. The subject tab leads its row and never leaves it; closing it closes the
// group and discards the workspace, unless the other side of its split can take over.
import { forgetClosed, remember } from './closed.js';
import { forget } from './history.js';
import { groupShowing, workspaceOf, workspaceOfTab } from './select.js';
import { joinedTabs, newWorkspace, splitTab, withTab, withoutTab } from './splits.js';
import { refKey } from './tab.js';
import { group } from './place.js';
import { findGroup, groupsOf, newGroup, removeLeaf } from './tree.js';
import type { Edge, Group, Layout, Ref, Tab, Workspace } from './types.js';
import { findSubject, newDraft, put, showing } from './workspace.js';

/** A place in a group's row, or a side of the pane showing a tab. */
export type MoveTarget = { groupId: string; index: number } | { tabId: string; edge: Edge };

const without = <T>(record: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));

/** Take a group and its workspace away. Focus goes to the group that took its place; the last group becomes a new draft. */
function dropGroup(layout: Layout, group: Group): Layout {
  const groupId = group.id;
  const workspaces = without(layout.workspaces, group.workspaceId);
  const at = groupsOf(layout.root).findIndex((g) => g.id === groupId);
  const root = removeLeaf(layout.root, groupId);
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

export function closeGroup(layout: Layout, groupId: string): Layout {
  const group = findGroup(layout.root, groupId);
  if (!group) throw new Error(`Group ${groupId} is not in the layout`);
  return remember(layout, workspaceOf(layout, group), dropGroup(layout, group));
}

/** The tab that becomes the subject when the subject tab closes: another side of its split, unless a group already stands for it. */
export function heirOf(layout: Layout, workspace: Workspace): Tab | undefined {
  const subject = workspace.tabs[0]!;
  return joinedTabs(workspace, subject.id).find((t) => t !== subject && !showing(layout, t.ref));
}

/** Close the subject tab and make `heir` the subject. A parked workspace it already had joins this one. */
function succeed(layout: Layout, workspace: Workspace, heir: Tab): Layout {
  const rest = withoutTab(workspace, workspace.tabs[0]!.id);
  const parked = findSubject(layout, heir.ref);
  const held = new Set(rest.tabs.map((t) => refKey(t.ref)));
  const joining = (parked?.tabs ?? []).filter((t) => !held.has(refKey(t.ref)));
  const workspaces = parked ? without(layout.workspaces, parked.id) : layout.workspaces;
  return put(
    { ...layout, workspaces },
    {
      ...rest,
      subject: heir.ref,
      tabs: [heir, ...rest.tabs.filter((t) => t !== heir), ...joining],
    },
  );
}

function dropTab(layout: Layout, workspace: Workspace, tabId: string): Layout {
  if (workspace.tabs[0]!.id !== tabId) return put(layout, withoutTab(workspace, tabId));
  const heir = heirOf(layout, workspace);
  if (heir) return succeed(layout, workspace, heir);
  const group = groupShowing(layout, workspace.id);
  return group
    ? dropGroup(layout, group)
    : { ...layout, workspaces: without(layout.workspaces, workspace.id) };
}

/** A tab already gone with its workspace earlier in the batch is skipped. */
const eachTab = (
  layout: Layout,
  tabIds: string[],
  close: (l: Layout, workspace: Workspace, tabId: string) => Layout,
): Layout =>
  tabIds.reduce((l, id) => {
    const workspace = workspaceOfTab(l, id);
    return workspace ? close(l, workspace, id) : l;
  }, layout);

export const closeTabs = (layout: Layout, tabIds: string[]): Layout =>
  eachTab(layout, tabIds, (l, workspace, id) => remember(l, workspace, dropTab(l, workspace, id)));

/** Close every tab but `tabId` and the subject tab. */
export function closeOthers(layout: Layout, tabId: string): Layout {
  const workspace = workspaceOfTab(layout, tabId);
  if (!workspace) throw new Error(`Tab ${tabId} is not in the layout`);
  const keep = new Set([workspace.tabs[0]!.id, tabId]);
  const others = workspace.tabs.filter((t) => !keep.has(t.id));
  const kept = others.reduce((w, t) => withoutTab(w, t.id), workspace);
  const next = remember(layout, workspace, put(layout, { ...kept, activeId: tabId }));
  const group = groupShowing(layout, workspace.id);
  return group ? { ...next, focusedGroupId: group.id } : next;
}

/** Close tabs (and so workspaces) whose ref matches, for good: Back and reopening forget them too. */
export function closeWhere(layout: Layout, gone: (ref: Ref) => boolean): Layout {
  const ids = Object.values(layout.workspaces).flatMap((w) =>
    w.tabs.filter((t, i) => gone(t.ref) || (i === 0 && gone(w.subject))).map((t) => t.id),
  );
  const next = eachTab(layout, ids, dropTab);
  return {
    ...next,
    history: forget(next.history, (e) => !gone(e.ref)),
    closed: forgetClosed(next.closed, gone),
  };
}

const tabIn = (layout: Layout, tabId: string): { workspace: Workspace; tab: Tab } => {
  const workspace = workspaceOfTab(layout, tabId);
  const tab = workspace?.tabs.find((t) => t.id === tabId);
  if (!workspace || !tab) throw new Error(`Tab ${tabId} is not in the layout`);
  return { workspace, tab };
};

/** Take the tab out of its workspace, so it can be put somewhere else. */
function detach(layout: Layout, tabId: string): { rest: Layout; tab: Tab } {
  const { workspace, tab } = tabIn(layout, tabId);
  if (tab === workspace.tabs[0]) throw new Error('The subject tab cannot move');
  return { rest: put(layout, withoutTab(workspace, tabId)), tab };
}

/** Move a tab to a place in a row, where it stands alone, or to a side of a pane, which it then shares the group with. */
export function moveTab(layout: Layout, tabId: string, target: MoveTarget): Layout {
  const from = tabIn(layout, tabId);
  const dest =
    'edge' in target
      ? tabIn(layout, target.tabId).workspace
      : workspaceOf(layout, findGroup(layout.root, target.groupId)!);
  const focused = { ...layout, focusedGroupId: groupShowing(layout, dest.id)!.id };
  const staying = from.workspace === dest;
  if ('edge' in target && staying)
    return put(focused, splitTab(dest, from.tab, target.tabId, target.edge));
  const { rest, tab } = detach(focused, tabId);
  const into = rest.workspaces[dest.id]!;
  const twin = into.tabs.find((t) => refKey(t.ref) === refKey(tab.ref));
  if ('edge' in target) return put(rest, splitTab(into, twin ?? tab, target.tabId, target.edge));
  const shift = staying && dest.tabs.indexOf(tab) < target.index ? 1 : 0;
  return put(
    rest,
    twin ? { ...into, activeId: twin.id } : withTab(into, tab, target.index - shift),
  );
}

/** Give a tab a group of its own, right of the one it was in. */
export function moveToNewGroup(layout: Layout, tabId: string): Layout {
  const from = groupShowing(layout, tabIn(layout, tabId).workspace.id)!;
  const { rest, tab } = detach(layout, tabId);
  return group(rest, tab, from.id);
}
