import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { useChatList } from '../../lib/chatRows.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  NEEDS_YOU_KEY,
  applyFrozenOrder,
  captureOrder,
  effectiveGrouping,
  groupByTasks,
  groupChats,
  liftNeedsYou,
  needsYouIds,
  sortAttentionQueue,
  type FrozenOrder,
  type Grouped,
  type TasksView,
} from '../../lib/chatGroups.js';
import {
  groupByStatus,
  listFilterParts,
  matchesStateFilter,
  useListViewStore,
  type SidebarGrouping,
  type StatusGroup,
} from '@patch/client';
import {
  isRunning,
  needsAttention,
  useChatStore,
  useTasksStore,
  type ChatRow,
  useExperimental,
} from '@patch/client';
import { useSelectionStore } from '../../stores/selectionStore.js';
import { useFocusedChatId } from '../../stores/layoutStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { UNSORTED_KEY, areaKey } from '../TasksList.js';

/** True once any chat other than the Manager exists. */
export function useHasChats(): boolean {
  return useChatStore((s) => Object.keys(s.chats).some((id) => id !== SPECIAL_THREAD_IDS.manager));
}

export interface SidebarModel {
  /** Every bucket, unfiltered; the cold-storage lists draw from it. */
  grouped: Grouped;
  /** The active list after the state filter and needs-attention mode. */
  view: Grouped;
  /** Chats waiting on the user, drawn above everything else; empty while a filter narrows the list. */
  needsYou: ChatRow[];
  needsYouCollapsed: boolean;
  grouping: SidebarGrouping;
  statusGroups: StatusGroup[];
  tasksView: TasksView | null;
  /** Pinned chats that sit in a task are drawn under it, not in Pinned. */
  pinnedShown: ChatRow[];
  /** Project keys folded away; empty while a filter narrows the list. */
  collapsed: string[];
  attentionOnly: boolean;
  attentionEmpty: boolean;
  /** Positions hold still while the pointer is over the list. */
  holdOrder: () => void;
  releaseOrder: () => void;
}

/** The list as it stood when the pointer came over it. */
interface HeldList {
  order: FrozenOrder;
  waitingIds: ReadonlySet<string>;
}

/**
 * Nothing reorders while the pointer is over the list: the order is captured as
 * the pointer enters and held until it leaves, whatever the sort. Row data keeps
 * updating; only positions wait. A manual drag-reorder is the one change asked
 * for while the pointer is over the list, so it re-captures the held order.
 */
function useHeldGroups(): {
  grouped: Grouped;
  /** Who is in the Needs you section: held with the order. */
  waitingIds: ReadonlySet<string>;
  holdOrder: () => void;
  releaseOrder: () => void;
} {
  const chats = useChatList();
  const chatSort = useListViewStore((s) => s.chatSort);
  const groupSort = useListViewStore((s) => s.groupSort);
  const manualOrder = useUiStore((s) => s.manualOrder);
  const folderOrder = useUiStore((s) => s.folderOrder);
  const fresh = useMemo(
    () =>
      groupChats(chats, {
        chatSort,
        groupSort,
        manualOrder,
        folderOrder,
      }),
    [chats, chatSort, groupSort, manualOrder, folderOrder],
  );
  const [held, setHeld] = useState<HeldList | null>(null);
  const freshRef = useRef(fresh);
  freshRef.current = fresh;
  const grouped = useMemo(
    () => (held ? applyFrozenOrder(fresh, held.order) : fresh),
    [fresh, held],
  );
  const waitingIds = useMemo(() => held?.waitingIds ?? needsYouIds(fresh), [fresh, held]);

  const manualOrderSeen = useRef(manualOrder);
  const folderOrderSeen = useRef(folderOrder);
  useEffect(() => {
    if (manualOrderSeen.current === manualOrder && folderOrderSeen.current === folderOrder) return;
    manualOrderSeen.current = manualOrder;
    folderOrderSeen.current = folderOrder;
    setHeld((h) => (h === null ? null : { ...h, order: captureOrder(freshRef.current) }));
  }, [manualOrder, folderOrder]);

  const holdOrder = useCallback(
    () =>
      setHeld({ order: captureOrder(freshRef.current), waitingIds: needsYouIds(freshRef.current) }),
    [],
  );
  const releaseOrder = useCallback(() => setHeld(null), []);
  return { grouped, waitingIds, holdOrder, releaseOrder };
}

/**
 * What the list shows: the state filter first (it works with or without
 * needs-attention mode), then needs-attention mode, which keeps `done` and
 * `permission` chats in the queue's own stable order. So the row never vanishes
 * under the pointer, a state filter keeps the chat in view for as long as it is
 * in view, and the queue keeps it until a reply hands it back to the agent.
 */
function useFilteredView(grouped: Grouped): { view: Grouped; attentionOnly: boolean } {
  const { attentionOnly, stateFilter } = listFilterParts(useListViewStore((s) => s.filter));
  const activeChatId = useFocusedChatId();
  const activeIsWorking = useChatStore(
    (s) => activeChatId !== null && isRunning(s.chats[activeChatId]),
  );
  const heldChatId = activeIsWorking ? null : activeChatId;
  const view = useMemo(() => {
    const inState = (c: ChatRow): boolean =>
      matchesStateFilter(c, stateFilter) || c.chatId === activeChatId;
    const stateFiltered =
      stateFilter === 'all'
        ? grouped
        : {
            ...grouped,
            pinned: grouped.pinned.filter(inState),
            folders: grouped.folders
              .map((g) => ({ ...g, rows: g.rows.filter(inState) }))
              .filter((f) => f.rows.length > 0),
          };
    if (!attentionOnly) return stateFiltered;
    const matches = (c: ChatRow): boolean => needsAttention(c) || c.chatId === heldChatId;
    return {
      ...stateFiltered,
      pinned: sortAttentionQueue(stateFiltered.pinned.filter(matches)),
      folders: stateFiltered.folders
        .map((g) => ({ ...g, rows: sortAttentionQueue(g.rows.filter(matches)) }))
        .filter((f) => f.rows.length > 0),
    };
  }, [grouped, attentionOnly, activeChatId, heldChatId, stateFilter]);
  return { view, attentionOnly };
}

/**
 * The sidebar's list model, and the order of the selectable rows as drawn —
 * published to the selection store so a shift-click resolves a range the user
 * can see. `searching` replaces the list with results, which has none.
 */
export function useSidebarView(searching: boolean): SidebarModel {
  const { grouped, waitingIds, holdOrder, releaseOrder } = useHeldGroups();
  const { view: filtered, attentionOnly } = useFilteredView(grouped);
  const tasksOn = useExperimental('experimentalTasks');
  const grouping = effectiveGrouping(
    useListViewStore((s) => s.grouping),
    tasksOn,
  );
  const filtering = useListViewStore((s) => s.filter !== 'all');
  const folded = useUiStore((s) => s.collapsedFolders);
  const { needsYou, ...view } = useMemo(
    () => (filtering ? { ...filtered, needsYou: [] } : liftNeedsYou(filtered, waitingIds)),
    [filtering, filtered, waitingIds],
  );
  const needsYouCollapsed = folded.includes(NEEDS_YOU_KEY);
  const taskAreas = useTasksStore((s) => s.areas);
  const taskList = useTasksStore((s) => s.tasks);

  // A lone project is never folded: folding it would empty the list. A filter
  // suspends folds rather than clearing them, so a fold that hid a match does
  // not read as the filter missing it.
  const soleProject = view.folders.length <= 1;
  const collapsed = useMemo(
    () => (filtering || soleProject ? [] : folded),
    [filtering, folded, soleProject],
  );

  const statusGroups = useMemo(
    () => (grouping === 'status' ? groupByStatus(view.folders.flatMap((f) => f.rows)) : []),
    [grouping, view.folders],
  );
  const tasksView = useMemo(
    () =>
      grouping === 'tasks' ? groupByTasks(view.pinned, view.folders, taskAreas, taskList) : null,
    [grouping, view.pinned, view.folders, taskAreas, taskList],
  );
  const pinnedShown = useMemo(
    () =>
      tasksView ? view.pinned.filter((c) => !tasksView.pinnedInTask.has(c.chatId)) : view.pinned,
    [view.pinned, tasksView],
  );

  const selectableOrder = useMemo(() => {
    if (searching) return [];
    const lead = needsYouCollapsed ? [] : needsYou;
    if (tasksView !== null) {
      const tasksDrawn = tasksView.areas.flatMap((a) =>
        collapsed.includes(areaKey(a.id)) ? [] : a.tasks.flatMap((t) => t.rows),
      );
      const unsorted = collapsed.includes(UNSORTED_KEY) ? [] : tasksView.unsorted;
      return [...lead, ...pinnedShown, ...tasksDrawn, ...unsorted].map((c) => c.chatId);
    }
    const listed = grouping === 'status' ? statusGroups : view.folders;
    return [
      ...lead,
      ...view.pinned,
      ...listed.flatMap((f) => (collapsed.includes(f.key) ? [] : f.rows)),
    ].map((c) => c.chatId);
  }, [
    searching,
    needsYou,
    needsYouCollapsed,
    tasksView,
    pinnedShown,
    collapsed,
    view.pinned,
    view.folders,
    grouping,
    statusGroups,
  ]);
  useEffect(() => {
    useSelectionStore.getState().setOrder(selectableOrder);
  }, [selectableOrder]);

  const attentionEmpty = attentionOnly && view.pinned.length === 0 && view.folders.length === 0;
  return {
    grouped,
    view,
    needsYou,
    needsYouCollapsed,
    grouping,
    statusGroups,
    tasksView,
    pinnedShown,
    collapsed,
    attentionOnly,
    attentionEmpty,
    holdOrder,
    releaseOrder,
  };
}
