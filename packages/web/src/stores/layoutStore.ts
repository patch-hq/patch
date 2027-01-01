// The layout store: the only mutable state for what is open, where, and what is
// focused. Every action builds the next layout with the pure model, then `commit`s it.
import { create } from 'zustand';
import { pathAfter, useFilesStore } from '@patch/client';
import { errorCopy } from '@patch/wire';
import { TAB_KINDS, type KindBehaviour } from '../layout/tabKinds.js';
import {
  closeGroup,
  closeOthers,
  closeTabs,
  closeWhere,
  moveTab,
  moveToNewGroup,
  type MoveTarget,
} from '../model/close.js';
import { reopen } from '../model/closed.js';
import { commit, go, target } from '../model/commit.js';
import { retarget } from '../model/history.js';
import { place, type Intent } from '../model/place.js';
import {
  focusedChatId,
  focusedWorkspace,
  groupShowing,
  tabsOf,
  workspaceOfTab,
} from '../model/select.js';
import { refKey, sameRef, setDirty, setPage } from '../model/tab.js';
import { resize } from '../model/tree.js';
import type { Edge, Layout, Pane, Ref, Split, Tab } from '../model/types.js';
import {
  activate,
  aim,
  emptyLayout,
  navigateTab,
  newDraft,
  put,
  remap,
  remapClosed,
} from '../model/workspace.js';
import { useUiStore } from './uiStore.js';

export type { MoveTarget };

export interface LayoutState extends Layout {
  /** Install a layout read at boot. */
  load(layout: Layout): void;
  /** Open `ref` per `intent` (see model/place.ts). */
  place(ref: Ref, intent: Intent, seq?: number): void;
  /** A new empty group beside the focused one, with its own new-chat draft. */
  newGroup(): void;
  /** The tab shows `ref`: in-page navigation, recorded in Back. */
  navigate(tabId: string, ref: Ref): void;
  /** A draft tab became what it was a draft of: same tab, same place in Back, no new entry. Nothing if the tab is gone. */
  promote(tabId: string, ref: Ref): void;
  /** Back (-1) and Forward (+1) along the app-wide history. Refused, with a message, when it would change a dirty tab. */
  go(delta: number): void;
  focusGroup(groupId: string): void;
  setActive(groupId: string, tabId: string): void;
  /**
   * Every way a tab or group closes comes through here: when any lost tab has unsaved
   * changes the user is asked first, and declining closes none. Closing the subject tab
   * closes the group; the last group becomes a new draft.
   */
  closeTabs(tabIds: string[]): Promise<void>;
  closeTab(tabId: string): Promise<void>;
  closeGroup(groupId: string): Promise<void>;
  /** Close every tab but this one and the subject tab. */
  closeOthers(tabId: string): Promise<void>;
  /** Put back what was closed last; nothing when nothing is left to. */
  reopen(): void;
  /** Close tabs and workspaces whose ref matches, for good: Back and reopening forget them too. */
  closeWhere(gone: (ref: Ref) => boolean): Promise<void>;
  /** A file or folder was renamed: the tabs on it, or on files inside it, show the new path. A tab left on something that used to have that path closes. */
  moveFiles(hostId: string, from: string, to: string): Promise<void>;
  /** Reorder, move to another group's row, or share a group with the pane it is put beside. */
  moveTab(tabId: string, target: MoveTarget): void;
  /** Give the tab a group of its own. */
  moveToNewGroup(tabId: string): void;
  /** Show the tab beside what its group is showing; the active tab gets a new chat beside it (⌘\\). */
  splitTab(tabId: string, edge: Edge): void;
  cycleTab(delta: number): void;
  /** Activate the focused workspace's tab at `index`; negative counts from the end. Nothing if there is none. */
  selectTab(index: number): void;
  resize(splitId: string, index: number, delta: number): void;
  /** The same, for a split inside a group. */
  resizePanes(workspaceId: string, splitId: string, index: number, delta: number): void;
  setDirty(tabId: string, dirty: boolean): void;
  setPage(tabId: string, page: NonNullable<Tab['page']>): void;
  clearSeq(tabId: string): void;
}

const layoutOf = ({ root, focusedGroupId, workspaces, history, closed }: LayoutState): Layout => ({
  root,
  focusedGroupId,
  workspaces,
  history,
  closed,
});

export const useLayoutStore = create<LayoutState>((set, get) => {
  const snapshot = (): Layout => layoutOf(get());
  const write = (next: Layout, record = true): void => set(commit(next, record));
  const editTab = (tabId: string, fn: (t: Tab) => Tab): void => {
    const workspace = workspaceOfTab(get(), tabId);
    if (workspace) {
      set(
        put(snapshot(), {
          ...workspace,
          tabs: workspace.tabs.map((t) => (t.id === tabId ? fn(t) : t)),
        }),
      );
    }
  };

  /** Apply `build` now when nothing would be lost, otherwise once the user agrees to discard. */
  const unlessDirty = async (build: (l: Layout) => Layout): Promise<void> => {
    const after = new Set(tabsOf(commit(build(snapshot()), true)).map((t) => t.id));
    const lost = tabsOf(get()).filter((t) => t.dirty && !after.has(t.id));
    if (lost.length > 0) {
      const names = lost.map((t) =>
        (TAB_KINDS[t.ref.kind] as KindBehaviour<Ref>).title(t.ref, { name: () => undefined }),
      );
      const discard = await useUiStore.getState().confirm({
        title: 'Unsaved changes',
        message: `Discard unsaved changes to ${names.join(', ')}?`,
        confirmLabel: 'Discard',
        danger: true,
      });
      if (!discard) return;
      const kept = new Set(tabsOf(build(snapshot())).map((t) => refKey(t.ref)));
      for (const { ref } of lost) {
        // Before the editor goes: closing one saves the text it holds.
        if (ref.kind === 'file' && !kept.has(refKey(ref)))
          useFilesStore.getState().forget(ref.hostId, ref.path);
      }
    }
    write(build(snapshot()));
  };

  return {
    ...emptyLayout(),
    load: (layout) => set(layout),
    place: (ref, intent, seq) => write(place(snapshot(), ref, intent, seq)),
    newGroup: () => write(place(snapshot(), newDraft(), 'group')),
    navigate: (tabId, ref) => write(navigateTab(snapshot(), tabId, ref)),
    promote: (tabId, ref) => {
      const workspace = workspaceOfTab(get(), tabId);
      const tab = workspace?.tabs.find((t) => t.id === tabId);
      if (!workspace || !tab) return;
      const promoted = {
        ...workspace,
        subject: workspace.tabs[0]!.id === tabId ? ref : workspace.subject,
        tabs: workspace.tabs.map((t) => (t === tab ? aim(t, ref) : t)),
      };
      const layout = put(snapshot(), promoted);
      const history = retarget(layout.history, tabId, tab.ref, ref);
      const closed = remapClosed(layout.closed, (r) =>
        sameRef(r, workspace.subject) ? promoted.subject : r,
      );
      write({ ...layout, history, closed }, false);
    },
    go: (delta) => {
      const entry = target(get(), delta);
      if (!entry) return;
      const tab = workspaceOfTab(get(), entry.tabId)?.tabs.find((t) => t.id === entry.tabId);
      if (tab?.dirty && !sameRef(tab.ref, entry.ref)) {
        useUiStore.getState().pushError(errorCopy.title('backForwardBlocked'), {
          detail: 'The current tab has unsaved changes',
        });
        return;
      }
      write(go(snapshot(), delta), false);
    },
    focusGroup: (groupId) => write({ ...snapshot(), focusedGroupId: groupId }),
    setActive: (groupId, tabId) => {
      const workspace = workspaceOfTab(get(), tabId);
      if (!workspace || groupShowing(get(), workspace.id)?.id !== groupId)
        throw new Error(`Tab ${tabId} is not shown by group ${groupId}`);
      write({ ...activate(snapshot(), workspace.id, tabId), focusedGroupId: groupId });
    },
    closeTabs: (tabIds) => unlessDirty((l) => closeTabs(l, tabIds)),
    closeTab: (tabId) => get().closeTabs([tabId]),
    closeGroup: (groupId) => unlessDirty((l) => closeGroup(l, groupId)),
    closeOthers: (tabId) => unlessDirty((l) => closeOthers(l, tabId)),
    reopen: () => write(reopen(snapshot())),
    closeWhere: (gone) => unlessDirty((l) => closeWhere(l, gone)),
    moveFiles: (hostId, from, to) => {
      const after = pathAfter(hostId, from, to);
      return unlessDirty((l) =>
        remap(
          closeWhere(l, (ref) => ref.kind === 'file' && after(ref.hostId, ref.path) === null),
          (ref) => (ref.kind === 'file' ? { ...ref, path: after(ref.hostId, ref.path)! } : ref),
        ),
      );
    },
    moveTab: (tabId, to) => write(moveTab(snapshot(), tabId, to)),
    moveToNewGroup: (tabId) => write(moveToNewGroup(snapshot(), tabId)),
    splitTab: (tabId, edge) => {
      const activeId = workspaceOfTab(get(), tabId)?.activeId;
      if (activeId === undefined) throw new Error(`Tab ${tabId} is not in the layout`);
      if (activeId === tabId) get().place(newDraft(), { type: 'split', tabId, edge });
      else get().moveTab(tabId, { tabId: activeId, edge });
    },
    cycleTab: (delta) => {
      const workspace = focusedWorkspace(get());
      const i = workspace.tabs.findIndex((t) => t.id === workspace.activeId);
      const next = workspace.tabs[(i + delta + workspace.tabs.length) % workspace.tabs.length]!;
      get().setActive(get().focusedGroupId, next.id);
    },
    selectTab: (index) => {
      const tab = focusedWorkspace(get()).tabs.at(index);
      if (tab) get().setActive(get().focusedGroupId, tab.id);
    },
    resize: (splitId, index, delta) => set({ root: resize(get().root, splitId, index, delta) }),
    resizePanes: (workspaceId, splitId, index, delta) => {
      const workspace = get().workspaces[workspaceId];
      if (!workspace) throw new Error(`Workspace ${workspaceId} is not in the layout`);
      const splits = workspace.splits.map(
        (s) => resize<Pane>(s, splitId, index, delta) as Split<Pane>,
      );
      set(put(snapshot(), { ...workspace, splits }));
    },
    setDirty: (tabId, dirty) => editTab(tabId, (t) => setDirty(t, dirty)),
    setPage: (tabId, page) => editTab(tabId, (t) => setPage(t, page)),
    clearSeq: (tabId) => editTab(tabId, ({ pendingSeq: _, ...t }) => t),
  };
});

/** The chat the focused subject belongs to: what the user is looking at. */
export const useFocusedChatId = (): string | null => useLayoutStore((s) => focusedChatId(s));
