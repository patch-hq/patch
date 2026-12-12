// Payloads as the v3 layout store wrote them (`patch.layout.v3`): per-tab history, groups of tabs.
import type { Ref } from '../model/types.js';

export interface V3Tab {
  id: string;
  entries: Ref[];
  at: number;
  pendingSeq?: number;
}
export interface V3Group {
  type: 'group';
  id: string;
  tabs: V3Tab[];
  activeId: string | null;
}
export interface V3Split {
  type: 'split';
  id: string;
  dir: 'row' | 'column';
  children: { node: V3Group | V3Split; size: number }[];
}

export const v3Tab = (id: string, ref: Ref, history: Ref[] = []): V3Tab => ({
  id,
  entries: [...history, ref],
  at: history.length,
});

export const v3Group = (id: string, tabs: V3Tab[], active = 0): V3Group => ({
  type: 'group',
  id,
  tabs,
  activeId: tabs[active]?.id ?? null,
});

export const v3Split = (
  id: string,
  dir: 'row' | 'column',
  ...nodes: (V3Group | V3Split)[]
): V3Split => ({
  type: 'split',
  id,
  dir,
  children: nodes.map((node) => ({ node, size: 1 / nodes.length })),
});

export const v3 = (root: V3Group | V3Split, focusedGroupId: string): unknown => ({
  v: 3,
  root,
  focusedGroupId,
});
