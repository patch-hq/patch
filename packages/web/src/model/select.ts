// Pure selectors over a layout.
import { shownTabs } from './splits.js';
import { homeOf, refKey } from './tab.js';
import { findGroup, groupsOf } from './tree.js';
import type { Group, Ref, Scene, Selection, Tab, Workspace } from './types.js';

const must = <T>(value: T | undefined, what: string): T => {
  if (value === undefined) throw new Error(`${what} is not in the layout`);
  return value;
};

export const workspaceOf = (layout: Scene, group: Group): Workspace =>
  must(layout.workspaces[group.workspaceId], `Workspace ${group.workspaceId}`);

export const activeTab = (workspace: Workspace): Tab =>
  must(
    workspace.tabs.find((t) => t.id === workspace.activeId),
    `Active tab ${workspace.activeId}`,
  );

export const focusedGroup = (layout: Scene): Group =>
  must(findGroup(layout.root, layout.focusedGroupId), `Focused group ${layout.focusedGroupId}`);

export const focusedWorkspace = (layout: Scene): Workspace =>
  workspaceOf(layout, focusedGroup(layout));

export const focusedTab = (layout: Scene): Tab => activeTab(focusedWorkspace(layout));

export const focusedRef = (layout: Scene): Ref => focusedTab(layout).ref;

/** The one selection fact: what the focused group is a window onto. Each side of a split stands for itself. */
export function focusedSubject(layout: Scene): Ref {
  const workspace = focusedWorkspace(layout);
  return shownTabs(workspace).length > 1 ? homeOf(activeTab(workspace).ref) : workspace.subject;
}

export const chatIdOf = (ref: Ref): string | null =>
  'chatId' in ref && ref.chatId !== undefined ? ref.chatId : null;

/** The chat the focused subject belongs to: a chat, or one of its tools and files. */
export const focusedChatId = (layout: Scene): string | null => chatIdOf(focusedSubject(layout));

/** The ref of every tab on screen, left to right. */
export const visibleRefs = (layout: Scene): Ref[] =>
  groupsOf(layout.root).flatMap((g) => shownTabs(workspaceOf(layout, g)).map((t) => t.ref));

/** The chats the visible tabs belong to. */
export const visibleChatIds = (layout: Scene): string[] =>
  visibleRefs(layout).flatMap((ref) => chatIdOf(ref) ?? []);

export const tabsOf = (layout: Scene): Tab[] =>
  Object.values(layout.workspaces).flatMap((w) => w.tabs);

/** The tab showing `ref` in any workspace. */
export const findTab = (layout: Scene, ref: Ref): Tab | undefined =>
  tabsOf(layout).find((t) => t.ref.kind === ref.kind && refKey(t.ref) === refKey(ref));

export const workspaceOfTab = (layout: Scene, tabId: string): Workspace | undefined =>
  Object.values(layout.workspaces).find((w) => w.tabs.some((t) => t.id === tabId));

/** The group showing the workspace, if any. */
export const groupShowing = (layout: Scene, workspaceId: string): Group | undefined =>
  groupsOf(layout.root).find((g) => g.workspaceId === workspaceId);

/** Back can return to `entry`: its workspace lives and holds its tab, or the tab is a file carried to another. */
export function reachable(layout: Scene, entry: Selection): boolean {
  const workspace = layout.workspaces[entry.workspaceId];
  if (!workspace) return false;
  const holds = (w: Workspace): boolean => w.tabs.some((t) => t.id === entry.tabId);
  return (
    holds(workspace) || (entry.ref.kind === 'file' && Object.values(layout.workspaces).some(holds))
  );
}
