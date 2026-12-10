// Pure selectors over a layout.
import { current, refKey } from './tab.js';
import { findGroup, groupsOf } from './tree.js';
import type { Group, Layout, Node, Ref, Tab } from './types.js';

export interface Found {
  group: Group;
  tab: Tab;
  index: number;
}

export const activeTab = (group: Group): Tab | undefined =>
  group.tabs.find((t) => t.id === group.activeId);

export function focusedGroup(layout: Layout): Group {
  const group = findGroup(layout.root, layout.focusedGroupId);
  if (!group) throw new Error(`Focused group ${layout.focusedGroupId} is not in the layout`);
  return group;
}

export const focusedTab = (layout: Layout): Tab | undefined => activeTab(focusedGroup(layout));

export const focusedRef = (layout: Layout): Ref | undefined => {
  const tab = focusedTab(layout);
  return tab && current(tab);
};

/** The chat the focused tab belongs to: a chat, or one of its tools and files. */
export const focusedChatId = (layout: Layout): string | null => {
  const ref = focusedRef(layout);
  return ref ? chatIdOf(ref) : null;
};

/** The current ref of every group's active tab, left to right. */
export const visibleRefs = (layout: Layout): Ref[] =>
  groupsOf(layout.root).flatMap((g) => {
    const tab = activeTab(g);
    return tab ? [current(tab)] : [];
  });

/** The chats the visible tabs belong to. */
export const visibleChatIds = (layout: Layout): string[] =>
  visibleRefs(layout).flatMap((ref) => chatIdOf(ref) ?? []);

export const groupOf = (layout: Layout, tabId: string): Group | undefined =>
  groupsOf(layout.root).find((g) => g.tabs.some((t) => t.id === tabId));

/** Every tab by the key of its current ref, built once per tree identity. */
const indexes = new WeakMap<Node, Map<string, Found[]>>();

function indexOf(root: Node): Map<string, Found[]> {
  let index = indexes.get(root);
  if (!index) {
    index = new Map();
    for (const group of groupsOf(root)) {
      group.tabs.forEach((tab, i) => {
        const key = refKey(current(tab));
        const list = index!.get(key);
        if (list) list.push({ group, tab, index: i });
        else index!.set(key, [{ group, tab, index: i }]);
      });
    }
    indexes.set(root, index);
  }
  return index;
}

/** The tab showing `ref`, preferring the focused group, else the first in reading order. */
export function findByRef(layout: Layout, ref: Ref): Found | undefined {
  const all = indexOf(layout.root).get(refKey(ref));
  return all?.find((f) => f.group.id === layout.focusedGroupId) ?? all?.[0];
}

export const chatIdOf = (ref: Ref): string | null =>
  'chatId' in ref && ref.chatId !== undefined ? ref.chatId : null;
