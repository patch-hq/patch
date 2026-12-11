import { pathOf } from '../layout/tabKinds.js';
import { focusedRef, focusedTab } from '../model/select.js';
import { newTab } from '../model/tab.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import type { Group, Layout, Node, Ref, Split, Tab } from '../model/types.js';

export const chat = (chatId: string): Ref => ({ kind: 'chat', chatId });
export const file = (chatId: string, path: string): Ref => ({ kind: 'file', chatId, path });

/** A group of tabs showing `refs`, the one at `active` active (none when empty). */
export function group(id: string, refs: Ref[], active = 0, tabIds?: string[]): Group {
  const tabs: Tab[] = refs.map((r, i) => newTab(r, tabIds?.[i] ?? `${id}-t${i}`));
  return { type: 'group', id, tabs, activeId: tabs[active]?.id ?? null };
}

export const split = (id: string, dir: Split['dir'], ...nodes: Node[]): Split => ({
  type: 'split',
  id,
  dir,
  children: nodes.map((node) => ({ node, size: 1 / nodes.length })),
});

export const layout = (root: Node, focusedGroupId: string): Layout => ({ root, focusedGroupId });

export const dirty = (g: Group, index: number): Group => ({
  ...g,
  tabs: g.tabs.map((t, i) => (i === index ? { ...t, dirty: true } : t)),
});

/** What the focused tab shows, as the URL would say it (`?seq=` is the tab's jump target). */
export function shownPath(): string {
  const state = useLayoutStore.getState();
  const ref = focusedRef(state);
  const seq = focusedTab(state)?.pendingSeq;
  return ref ? pathOf(ref) + (seq === undefined ? '' : `?seq=${seq}`) : '';
}
