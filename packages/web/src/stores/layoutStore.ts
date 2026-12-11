// The layout store: the only mutable state for what is open, where, and what is
// focused. Every action is a thin call into the pure model (docs/plans/tabs-rework.md §4).
import { create } from 'zustand';
import { errorCopy } from '@patch/wire';
import { applyPlan, type Plan } from '../model/place.js';
import { focusedChatId, focusedTab, groupOf } from '../model/select.js';
import * as history from '../model/tab.js';
import {
  emptyGroup,
  emptyLayout,
  findGroup,
  groupsOf,
  insertTab,
  mapGroups,
  mapTab,
  removeGroup,
  removeTab,
  resize,
  splitGroup,
  updateGroup,
} from '../model/tree.js';
import { TAB_KINDS, type KindBehaviour } from '../layout/tabKinds.js';
import { current } from '../model/tab.js';
import { useUiStore } from './uiStore.js';
import type { Edge, Layout, Ref, Tab } from '../model/types.js';

export type MoveTarget = { groupId: string; index: number } | { groupId: string; edge: Edge };

export interface LayoutState extends Layout {
  /** Install a layout read at boot. */
  load(layout: Layout): void;
  /** Apply a placement plan from `model/place.ts`: the only way an open changes the tree. */
  place(plan: Plan): void;
  navigate(tabId: string, ref: Ref, opts?: { replace?: boolean }): void;
  /** Step the focused group's active tab along its own history. */
  back(): void;
  forward(): void;
  focusGroup(groupId: string): void;
  setActive(groupId: string, tabId: string): void;
  /**
   * Every way a tab closes comes through here: when any of them has unsaved changes the
   * user is asked first, and declining closes none. Closing a group's last tab removes
   * the group; the last group of all stays, empty.
   */
  closeTabs(tabIds: string[]): Promise<void>;
  closeTab(tabId: string): Promise<void>;
  closeGroup(groupId: string): Promise<void>;
  /** Close every other tab in the group of `tabId`. */
  closeOthers(tabId: string): Promise<void>;
  /** Close tabs whose current ref matches and drop matching history entries from the rest. */
  closeWhere(gone: (ref: Ref) => boolean): Promise<void>;
  /** Reorder, move between groups, or drop on a group's edge to split it. */
  moveTab(tabId: string, target: MoveTarget): void;
  cycleTab(delta: number): void;
  resize(splitId: string, index: number, delta: number): void;
  setDirty(tabId: string, dirty: boolean): void;
  clearSeq(tabId: string): void;
  _reset(): void;
}

/** The layout with `groupId` gone, focus moved to the group that took its place. */
function withoutGroup(layout: Layout, groupId: string): Layout {
  const at = groupsOf(layout.root).findIndex((g) => g.id === groupId);
  const root = removeGroup(layout.root, groupId);
  if (root === null) return emptyLayout();
  if (layout.focusedGroupId !== groupId) return { root, focusedGroupId: layout.focusedGroupId };
  const groups = groupsOf(root);
  return { root, focusedGroupId: groups[Math.min(at, groups.length - 1)]!.id };
}

/** Close `tabId`, removing its group if it was the last tab (unless it is the only group). */
function closed(layout: Layout, tabId: string): Layout {
  const group = groupOf(layout, tabId);
  if (!group) return layout;
  if (group.tabs.length === 1 && groupsOf(layout.root).length > 1) {
    return withoutGroup(layout, group.id);
  }
  return { ...layout, root: updateGroup(layout.root, group.id, (g) => removeTab(g, tabId)) };
}

/** Move a tab within the group, to another group, or into a new group beside one. */
function moved(layout: Layout, tabId: string, target: MoveTarget): Layout {
  const source = groupOf(layout, tabId);
  const tab = source?.tabs.find((t) => t.id === tabId);
  if (!source || !tab) throw new Error(`Cannot move tab ${tabId}: it is not in the layout`);
  let root = updateGroup(layout.root, source.id, (g) => removeTab(g, tabId));
  let focusedGroupId = target.groupId;
  if ('index' in target) {
    const shift = source.id === target.groupId && source.tabs.indexOf(tab) < target.index ? 1 : 0;
    root = updateGroup(root, target.groupId, (g) => insertTab(g, tab, target.index - shift));
  } else {
    if (source.id === target.groupId && source.tabs.length === 1) return layout;
    const group = insertTab(emptyGroup(), tab, 0);
    root = splitGroup(root, target.groupId, target.edge, group);
    focusedGroupId = group.id;
  }
  const left = findGroup(root, source.id);
  if (left?.tabs.length === 0 && source.id !== target.groupId) {
    return withoutGroup({ root, focusedGroupId }, source.id);
  }
  return { root, focusedGroupId };
}

export const useLayoutStore = create<LayoutState>((set, get) => {
  const edit = (tabId: string, fn: (t: Tab) => Tab): void => {
    const group = groupOf(get(), tabId);
    if (group) set({ root: updateGroup(get().root, group.id, (g) => mapTab(g, tabId, fn)) });
  };
  /** A dirty tab is never left by history: say so instead. */
  const step = (move: (t: Tab) => Tab): void => {
    const tab = focusedTab(get());
    if (!tab) return;
    if (tab.dirty) {
      useUiStore.getState().pushError(errorCopy.title('backForwardBlocked'), {
        detail: 'The current tab has unsaved changes',
      });
      return;
    }
    edit(tab.id, move);
  };

  /** Run `close` now when nothing would be lost, otherwise once the user agrees to discard. */
  const unlessDirty = async (tabs: Tab[], close: () => void): Promise<void> => {
    const dirty = tabs.filter((t) => t.dirty);
    if (dirty.length > 0) {
      const names = dirty.map((t) => {
        const ref = current(t);
        return (TAB_KINDS[ref.kind] as KindBehaviour<Ref>).title(ref, { name: () => undefined });
      });
      const discard = await useUiStore.getState().confirm({
        title: 'Unsaved changes',
        message: `Discard unsaved changes to ${names.join(', ')}?`,
        confirmLabel: 'Discard',
        danger: true,
      });
      if (!discard) return;
    }
    close();
  };

  return {
    ...emptyLayout(),
    load: (layout) => set({ root: layout.root, focusedGroupId: layout.focusedGroupId }),
    place: (plan) => set(applyPlan(get(), plan)),
    navigate: (tabId, ref, opts) =>
      edit(tabId, ({ pendingSeq: _, ...t }) =>
        opts?.replace ? history.replace(t, ref) : history.push(t, ref),
      ),
    back: () => step(history.back),
    forward: () => step(history.forward),
    focusGroup: (groupId) => set({ focusedGroupId: groupId }),
    setActive: (groupId, tabId) =>
      set({
        root: updateGroup(get().root, groupId, (g) => ({ ...g, activeId: tabId })),
        focusedGroupId: groupId,
      }),
    closeTabs: (tabIds) => {
      const tabs = groupsOf(get().root).flatMap((g) => g.tabs.filter((t) => tabIds.includes(t.id)));
      return unlessDirty(tabs, () =>
        set(tabs.reduce((layout, t) => closed(layout, t.id), get() as Layout)),
      );
    },
    closeTab: (tabId) => get().closeTabs([tabId]),
    closeGroup: (groupId) => {
      const group = findGroup(get().root, groupId);
      return unlessDirty(group?.tabs ?? [], () => set(withoutGroup(get(), groupId)));
    },
    closeOthers: (tabId) => {
      const group = groupOf(get(), tabId);
      if (!group) return Promise.resolve();
      return unlessDirty(
        group.tabs.filter((t) => t.id !== tabId),
        () =>
          set({
            root: updateGroup(get().root, group.id, (g) => ({
              ...g,
              tabs: g.tabs.filter((t) => t.id === tabId),
              activeId: tabId,
            })),
            focusedGroupId: group.id,
          }),
      );
    },
    closeWhere: (gone) => {
      const tabs = groupsOf(get().root).flatMap((g) => g.tabs);
      return unlessDirty(
        tabs.filter((t) => history.prune(t, gone) === null),
        () => {
          let layout: Layout = get();
          for (const tab of tabs) {
            if (history.prune(tab, gone) === null) layout = closed(layout, tab.id);
          }
          const root = mapGroups(layout.root, (g) => ({
            ...g,
            tabs: g.tabs.flatMap((t) => {
              const kept = history.prune(t, gone);
              return kept ? [kept] : [];
            }),
          }));
          set({ ...layout, root });
        },
      );
    },
    moveTab: (tabId, target) => set(moved(get(), tabId, target)),
    cycleTab: (delta) => {
      const layout = get();
      const group = findGroup(layout.root, layout.focusedGroupId);
      if (!group || group.tabs.length === 0) return;
      const i = group.tabs.findIndex((t) => t.id === group.activeId);
      const next = group.tabs[(i + delta + group.tabs.length) % group.tabs.length]!;
      get().setActive(group.id, next.id);
    },
    resize: (splitId, index, delta) => set({ root: resize(get().root, splitId, index, delta) }),
    setDirty: (tabId, dirty) => edit(tabId, (t) => history.setDirty(t, dirty)),
    clearSeq: (tabId) => edit(tabId, ({ pendingSeq: _, ...t }) => t),
    _reset: () => set(emptyLayout()),
  };
});

/** The chat the focused tab belongs to: what the user is looking at. */
export const useFocusedChatId = (): string | null => useLayoutStore((s) => focusedChatId(s));
