// Workspaces: the tabs a group is a window onto, and every operation that changes one.
// A subject (any ref) has at most one workspace, shown by at most one group.
import { newDraftId } from '@patch/client';
import { withHistory } from './history.js';
import { groupShowing, workspaceOf, workspaceOfTab } from './select.js';
import { findGroup, newGroup, updateGroup } from './tree.js';
import { newTab, newWorkspace, refKey, sameRef } from './tab.js';
import {
  KINDS,
  type Group,
  type Layout,
  type Node,
  type Ref,
  type RefOf,
  type Tab,
  type Workspace,
} from './types.js';

export const newDraft = (): RefOf<'newChat'> => ({ kind: 'newChat', draft: newDraftId() });

export function emptyLayout(): Layout {
  const workspace = newWorkspace(newDraft());
  const group = newGroup(workspace.id);
  return withHistory({
    root: group,
    focusedGroupId: group.id,
    workspaces: { [workspace.id]: workspace },
  });
}

/** The subject a ref belongs to: what the sidebar lights and where an Open of it lands. */
export function homeOf(ref: Ref): Ref {
  const home = KINDS[ref.kind].home;
  if (home === 'self') return ref;
  if (home === 'chat') return { kind: 'chat', chatId: (ref as { chatId: string }).chatId };
  return { kind: home };
}

export const topRightGroup = (node: Node): Group =>
  node.type === 'group'
    ? node
    : topRightGroup((node.dir === 'row' ? node.children.at(-1)! : node.children[0]!).node);

export const findSubject = (layout: Layout, subject: Ref): Workspace | undefined =>
  Object.values(layout.workspaces).find((w) => refKey(w.subject) === refKey(subject));

/** The group showing the workspace whose subject is `subject`. */
export function showing(layout: Layout, subject: Ref): Group | undefined {
  const workspace = findSubject(layout, subject);
  return workspace && groupShowing(layout, workspace.id);
}

/** The workspace for `subject`: the one that exists (shown or parked), else a fresh one on `tab`. */
export const workspaceFor = (layout: Layout, subject: Ref, tab?: Tab): Workspace =>
  findSubject(layout, subject) ?? newWorkspace(subject, tab);

export const put = (layout: Layout, workspace: Workspace): Layout => ({
  ...layout,
  workspaces: { ...layout.workspaces, [workspace.id]: workspace },
});

/** The workspace's file tabs, apart from a file that is its subject. */
export const fileTabs = (workspace: Workspace): Tab[] =>
  workspace.tabs.slice(1).filter((t) => t.ref.kind === 'file');

/** Files belong to the group: the file tabs of `from` move to the end of `to`; a file subject leaves a copy of its tab. */
function carryFiles(from: Workspace, to: Workspace): [from: Workspace, to: Workspace] {
  const files = fileTabs(from);
  const subject = from.tabs[0]!;
  const held = new Set(to.tabs.map((t) => refKey(t.ref)));
  const carried = [...(subject.ref.kind === 'file' ? [newTab(subject.ref)] : []), ...files].filter(
    (t) => !held.has(refKey(t.ref)),
  );
  return [
    files.reduce((w, t) => withoutTab(w, t.id), from),
    { ...to, tabs: [...to.tabs, ...carried] },
  ];
}

/** Focus `groupId` and make it show `workspace`; the one it showed is parked without its files, which stay in the group. */
export function show(layout: Layout, groupId: string, workspace: Workspace): Layout {
  const [parked, shown] = carryFiles(
    workspaceOf(layout, findGroup(layout.root, groupId)!),
    workspace,
  );
  return {
    ...put(put(layout, parked), shown),
    root: updateGroup(layout.root, groupId, (g) => ({ ...g, workspaceId: shown.id })),
    focusedGroupId: groupId,
  };
}

/** Focus the group showing `subject`, else swap the focused group to its workspace. */
export function reveal(layout: Layout, subject: Ref): Layout {
  const shown = showing(layout, subject);
  return shown
    ? { ...layout, focusedGroupId: shown.id }
    : show(layout, layout.focusedGroupId, workspaceFor(layout, subject));
}

/** `tab` showing `ref`; a new target replaces the jump, the same page keeps it. */
export function aim(tab: Tab, ref: Ref, seq?: number): Tab {
  const { pendingSeq, ...rest } = tab;
  const keep = seq ?? (sameRef(tab.ref, ref) ? pendingSeq : undefined);
  return { ...rest, ref, ...(keep === undefined ? {} : { pendingSeq: keep }) };
}

function edit(layout: Layout, workspaceId: string, fn: (w: Workspace) => Workspace): Layout {
  const workspace = layout.workspaces[workspaceId];
  if (!workspace) throw new Error(`Workspace ${workspaceId} is not in the layout`);
  return put(layout, fn(workspace));
}

export const activate = (layout: Layout, workspaceId: string, tabId: string): Layout =>
  edit(layout, workspaceId, (w) => ({ ...w, activeId: tabId }));

export function navigateTab(layout: Layout, tabId: string, ref: Ref, seq?: number): Layout {
  const workspace = workspaceOfTab(layout, tabId);
  if (!workspace) throw new Error(`Tab ${tabId} is not in the layout`);
  return edit(layout, workspace.id, (w) => ({
    ...w,
    tabs: w.tabs.map((t) => (t.id === tabId ? aim(t, ref, seq) : t)),
  }));
}

/** Every ref replaced by what `to` makes of it, in Back too: the pages themselves moved. */
export function remap(layout: Layout, to: (ref: Ref) => Ref): Layout {
  return {
    ...layout,
    workspaces: Object.fromEntries(
      Object.entries(layout.workspaces).map(([id, w]) => [
        id,
        { ...w, subject: to(w.subject), tabs: w.tabs.map((t) => ({ ...t, ref: to(t.ref) })) },
      ]),
    ),
    history: {
      ...layout.history,
      entries: layout.history.entries.map((e) => ({ ...e, ref: to(e.ref) })),
    },
  };
}

/** Insert at `index` (clamped past the subject tab) and make the tab active. */
export function withTab(workspace: Workspace, tab: Tab, index: number): Workspace {
  const tabs = [...workspace.tabs];
  tabs.splice(Math.max(1, Math.min(index, tabs.length)), 0, tab);
  return { ...workspace, tabs, activeId: tab.id };
}

/** Remove a tab; if it was active the tab that takes its slot (else the previous one) is. */
export function withoutTab(workspace: Workspace, tabId: string): Workspace {
  const i = workspace.tabs.findIndex((t) => t.id === tabId);
  const tabs = workspace.tabs.filter((t) => t.id !== tabId);
  const activeId = workspace.activeId === tabId ? (tabs[i] ?? tabs[i - 1])!.id : workspace.activeId;
  return { ...workspace, tabs, activeId };
}

/** Add `ref` to the group's workspace and focus the group. A tab already on it is activated instead. */
export function addTab(
  layout: Layout,
  groupId: string,
  ref: Ref,
  seq?: number,
  index?: number,
): Layout {
  const group = findGroup(layout.root, groupId);
  if (!group) throw new Error(`Group ${groupId} is not in the layout`);
  const workspace = workspaceOf(layout, group);
  const existing = workspace.tabs.find((t) => refKey(t.ref) === refKey(ref));
  const next = existing
    ? {
        ...workspace,
        tabs: workspace.tabs.map((t) => (t === existing ? aim(t, ref, seq) : t)),
        activeId: existing.id,
      }
    : withTab(
        workspace,
        aim(newTab(ref), ref, seq),
        index ?? workspace.tabs.findIndex((t) => t.id === workspace.activeId) + 1,
      );
  return { ...put(layout, next), focusedGroupId: groupId };
}
