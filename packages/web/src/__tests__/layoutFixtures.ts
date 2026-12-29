import { pathOf } from '../layout/tabKinds.js';
import { withHistory } from '../model/history.js';
import { focusedRef, focusedTab, workspaceOf } from '../model/select.js';
import { groupsOf } from '../model/tree.js';
import { newTab } from '@patch/client';
import { useLayoutStore } from '../stores/layoutStore.js';
import type { Group, Layout, Node, Ref, Split, Workspace } from '../model/types.js';

export const chat = (chatId: string): Ref => ({ kind: 'chat', chatId });
export const view = (chatId: string, viewId: string): Ref => ({ kind: 'view', chatId, viewId });
export const jobs: Ref = { kind: 'jobs' };

/** A group showing the workspace `workspaceId` (its own id by default). */
export const group = (id: string, workspaceId: string = id): Group => ({
  type: 'group',
  id,
  workspaceId,
});

/** A workspace of `refs`, the first its subject; tab ids are `<id>-t<i>`. */
export function ws(id: string, refs: Ref[], active = 0): Workspace {
  const tabs = refs.map((r, i) => newTab(r, `${id}-t${i}`));
  return { id, subject: refs[0]!, tabs, activeId: tabs[active]!.id, splits: [] };
}

export const split = (id: string, dir: Split['dir'], ...nodes: Node[]): Split => ({
  type: 'split',
  id,
  dir,
  children: nodes.map((node) => ({ node, size: 1 / nodes.length })),
});

/** A layout over `workspaces` (shown and parked), history starting at the focused selection. */
export const layout = (root: Node, focusedGroupId: string, ...workspaces: Workspace[]): Layout =>
  withHistory({
    root,
    focusedGroupId,
    workspaces: Object.fromEntries(workspaces.map((w) => [w.id, w])),
  });

/** One group, `g1`, on one workspace of `refs` (the first its subject). */
export const single = (refs: Ref[], active = 0): Layout =>
  layout(group('g1', 'w1'), 'g1', ws('w1', refs, active));

/** What the focused tab shows, as the URL would say it (`?seq=` is the tab's jump target). */
export function shownPath(): string {
  const state = useLayoutStore.getState();
  const seq = focusedTab(state).pendingSeq;
  return pathOf(focusedRef(state)) + (seq === undefined ? '' : `?seq=${seq}`);
}

/** The refs of each group's workspace tabs, left to right. */
export const groupRefs = (): Ref[][] => {
  const state = useLayoutStore.getState();
  return groupsOf(state.root).map((g) => workspaceOf(state, g).tabs.map((t) => t.ref));
};
