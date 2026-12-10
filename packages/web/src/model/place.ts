// Where an open lands: one pure function from (layout, ref, intent) to a plan, and
// the pure application of that plan. Rows follow docs/plans/tabs-rework.md §5.
import { newTab, push, replace } from './tab.js';
import { activeTab, chatIdOf, findByRef, focusedGroup, groupOf } from './select.js';
import { emptyGroup, insertTab, mapTab, rightNeighbour, splitGroup, updateGroup } from './tree.js';
import { KINDS, type Edge, type Group, type Layout, type Ref, type Tab } from './types.js';

export type Intent =
  | 'here'
  | 'tab'
  | 'side'
  | 'window'
  | 'tool'
  | { type: 'promote'; tabId: string }
  | { type: 'drop-tab'; groupId: string; index: number }
  | { type: 'drop-edge'; groupId: string; edge: Edge };

/** `seq` is a chat's one-shot jump target; it lands on whichever tab ends up showing the ref. */
export type Plan = { seq?: number } & (
  | { op: 'focus'; groupId: string; tabId: string }
  | { op: 'navigate'; groupId: string; tabId: string; ref: Ref; replace: boolean }
  | { op: 'insert'; groupId: string; index: number; ref: Ref }
  | { op: 'split'; groupId: string; edge: Edge; ref: Ref }
  | { op: 'window'; ref: Ref }
);

const afterActive = (group: Group): number => {
  const active = activeTab(group);
  return active ? group.tabs.indexOf(active) + 1 : 0;
};

function focusOpen(layout: Layout, ref: Ref): Plan | undefined {
  const open = findByRef(layout, ref);
  return open && { op: 'focus', groupId: open.group.id, tabId: open.tab.id };
}

function here(ref: Ref, group: Group): Plan {
  const active = activeTab(group);
  if (!active || active.dirty)
    return { op: 'insert', groupId: group.id, index: afterActive(group), ref };
  return { op: 'navigate', groupId: group.id, tabId: active.id, ref, replace: false };
}

function side(layout: Layout, ref: Ref): Plan {
  const focused = focusedGroup(layout);
  const neighbour = rightNeighbour(layout.root, focused.id);
  if (!neighbour) return { op: 'split', groupId: focused.id, edge: 'right', ref };
  return focusOpen(layout, ref) ?? here(ref, neighbour);
}

function tool(layout: Layout, ref: Ref): Plan {
  const chatId = chatIdOf(ref);
  const chat = chatId === null ? undefined : findByRef(layout, { kind: 'chat', chatId });
  if (chat) return { op: 'insert', groupId: chat.group.id, index: chat.index + 1, ref };
  const group = focusedGroup(layout);
  return { op: 'insert', groupId: group.id, index: afterActive(group), ref };
}

function promote(layout: Layout, ref: Ref, tabId: string): Plan {
  const group = groupOf(layout, tabId);
  if (!group) throw new Error(`Cannot promote tab ${tabId}: it is not in the layout`);
  return { op: 'navigate', groupId: group.id, tabId, ref, replace: true };
}

function route(layout: Layout, ref: Ref, intent: Intent): Plan {
  if (typeof intent === 'object') {
    if (intent.type === 'promote') return promote(layout, ref, intent.tabId);
    return intent.type === 'drop-tab'
      ? { op: 'insert', groupId: intent.groupId, index: intent.index, ref }
      : { op: 'split', groupId: intent.groupId, edge: intent.edge, ref };
  }
  const group = focusedGroup(layout);
  switch (intent) {
    case 'here':
      return focusOpen(layout, ref) ?? here(ref, group);
    case 'tab':
      return { op: 'insert', groupId: group.id, index: afterActive(group), ref };
    case 'side':
      return side(layout, ref);
    case 'window':
      return { op: 'window', ref };
    case 'tool':
      return focusOpen(layout, ref) ?? tool(layout, ref);
  }
}

export function place(layout: Layout, ref: Ref, intent: Intent, seq?: number): Plan {
  const focusSingleton = 'singleton' in KINDS[ref.kind] && intent !== 'window';
  const plan = (focusSingleton ? focusOpen(layout, ref) : undefined) ?? route(layout, ref, intent);
  return seq === undefined ? plan : { ...plan, seq };
}

const jumpTo = ({ pendingSeq: _, ...tab }: Tab, seq: number | undefined): Tab =>
  seq === undefined ? tab : { ...tab, pendingSeq: seq };

/** The layout after `plan`. A `window` plan changes nothing: the caller opens the window. */
export function applyPlan(layout: Layout, plan: Plan): Layout {
  switch (plan.op) {
    case 'window':
      return layout;
    case 'focus':
      return {
        root: updateGroup(layout.root, plan.groupId, (g) => ({
          ...mapTab(g, plan.tabId, (t) => jumpTo(t, plan.seq ?? t.pendingSeq)),
          activeId: plan.tabId,
        })),
        focusedGroupId: plan.groupId,
      };
    case 'navigate':
      return {
        root: updateGroup(layout.root, plan.groupId, (g) =>
          mapTab(g, plan.tabId, (t) =>
            jumpTo(plan.replace ? replace(t, plan.ref) : push(t, plan.ref), plan.seq),
          ),
        ),
        focusedGroupId: plan.groupId,
      };
    case 'insert':
      return {
        root: updateGroup(layout.root, plan.groupId, (g) =>
          insertTab(g, jumpTo(newTab(plan.ref), plan.seq), plan.index),
        ),
        focusedGroupId: plan.groupId,
      };
    case 'split': {
      const group = insertTab(emptyGroup(), jumpTo(newTab(plan.ref), plan.seq), 0);
      return {
        root: splitGroup(layout.root, plan.groupId, plan.edge, group),
        focusedGroupId: group.id,
      };
    }
  }
}
