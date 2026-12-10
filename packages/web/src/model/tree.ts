// Pure operations on the layout tree. Invariants held by every function here:
// a split has at least two children, no split has a child split on its own axis,
// and a split's sizes sum to 1.
import type { Edge, Group, Layout, Node, Split, Tab } from './types.js';

export const MIN_PANE_FRACTION = 0.12;

export const emptyGroup = (): Group => ({
  type: 'group',
  id: crypto.randomUUID(),
  tabs: [],
  activeId: null,
});

export function emptyLayout(): Layout {
  const root = emptyGroup();
  return { root, focusedGroupId: root.id };
}

export function groupsOf(node: Node): Group[] {
  return node.type === 'group' ? [node] : node.children.flatMap((c) => groupsOf(c.node));
}

export function findGroup(node: Node, id: string): Group | undefined {
  if (node.type === 'group') return node.id === id ? node : undefined;
  for (const c of node.children) {
    const found = findGroup(c.node, id);
    if (found) return found;
  }
  return undefined;
}

/** A split of `children`, restored to the invariants: same-axis child splits are
 *  absorbed, sizes sum to 1, and fewer than two children is no split at all. */
function build(id: string, dir: Split['dir'], children: Split['children']): Node | null {
  const flat = children.flatMap((c) =>
    c.node.type === 'split' && c.node.dir === dir
      ? c.node.children.map((g) => ({ node: g.node, size: g.size * c.size }))
      : [c],
  );
  if (flat.length <= 1) return flat[0]?.node ?? null;
  const total = flat.reduce((n, c) => n + c.size, 0);
  return {
    type: 'split',
    id,
    dir,
    children: flat.map((c) => ({
      node: c.node,
      size: total > 0 ? c.size / total : 1 / flat.length,
    })),
  };
}

/** Rebuild a tree whose splits may break the invariants (loaded or hand-made). */
export function normalise(node: Node): Node {
  if (node.type === 'group') return node;
  const children = node.children.map((c) => ({ node: normalise(c.node), size: c.size }));
  const out = build(node.id, node.dir, children);
  if (out === null) throw new Error(`Split ${node.id} has no children`);
  return out;
}

/** Apply `fn` to every group, keeping untouched subtrees by identity. */
export function mapGroups(node: Node, fn: (g: Group) => Group): Node {
  if (node.type === 'group') return fn(node);
  let changed = false;
  const children = node.children.map((c) => {
    const next = mapGroups(c.node, fn);
    if (next !== c.node) changed = true;
    return next === c.node ? c : { ...c, node: next };
  });
  return changed ? { ...node, children } : node;
}

export function updateGroup(node: Node, id: string, fn: (g: Group) => Group): Node {
  return mapGroups(node, (g) => (g.id === id ? fn(g) : g));
}

/** Remove a group. Null when it was the only one. */
export function removeGroup(node: Node, id: string): Node | null {
  if (node.type === 'group') return node.id === id ? null : node;
  const children = node.children.flatMap((c) => {
    const next = removeGroup(c.node, id);
    return next === null ? [] : [{ ...c, node: next }];
  });
  return build(node.id, node.dir, children);
}

/** Put `group` beside `targetId` on `edge`. A same-axis parent gains a sibling; otherwise
 *  the target is wrapped in a new split. The new group takes half the target's share. */
export function splitGroup(node: Node, targetId: string, edge: Edge, group: Group): Node {
  const dir: Split['dir'] = edge === 'left' || edge === 'right' ? 'row' : 'column';
  const before = edge === 'left' || edge === 'top';
  const wrap = (target: Node): Node => ({
    type: 'split',
    id: crypto.randomUUID(),
    dir,
    children: before
      ? [
          { node: group, size: 0.5 },
          { node: target, size: 0.5 },
        ]
      : [
          { node: target, size: 0.5 },
          { node: group, size: 0.5 },
        ],
  });
  const visit = (n: Node): Node => {
    if (n.type === 'group') return n.id === targetId ? wrap(n) : n;
    const children = n.children.map((c) => ({ ...c, node: visit(c.node) }));
    return build(n.id, n.dir, children)!;
  };
  return visit(node);
}

/** Drag the divider after child `index`: it and the next child trade `delta`. A child
 *  never shrinks below MIN_PANE_FRACTION (less in a crowded split), nor below its size if already smaller. */
export function resize(node: Node, splitId: string, index: number, delta: number): Node {
  if (node.type === 'group') return node;
  if (node.id !== splitId) {
    let changed = false;
    const children = node.children.map((c) => {
      const next = resize(c.node, splitId, index, delta);
      if (next !== c.node) changed = true;
      return next === c.node ? c : { ...c, node: next };
    });
    return changed ? { ...node, children } : node;
  }
  const a = node.children[index];
  const b = node.children[index + 1];
  if (!a || !b) throw new Error(`Split ${splitId} has no divider ${index}`);
  const floor = Math.min(MIN_PANE_FRACTION, 0.5 / node.children.length);
  const d = Math.max(
    Math.min(floor, a.size) - a.size,
    Math.min(delta, b.size - Math.min(floor, b.size)),
  );
  const children = node.children.map((c, i) =>
    i === index ? { ...c, size: a.size + d } : i === index + 1 ? { ...c, size: b.size - d } : c,
  );
  return { ...node, children };
}

/** The group directly right of `id`: the leftmost group of the next sibling in the nearest row split. */
export function rightNeighbour(root: Node, id: string): Group | null {
  const visit = (n: Node): { found: boolean; next: Group | null } => {
    if (n.type === 'group') return { found: n.id === id, next: null };
    for (let i = 0; i < n.children.length; i++) {
      const r = visit(n.children[i]!.node);
      if (!r.found) continue;
      if (r.next) return r;
      const sibling = n.dir === 'row' ? n.children[i + 1] : undefined;
      return { found: true, next: sibling ? groupsOf(sibling.node)[0]! : null };
    }
    return { found: false, next: null };
  };
  return visit(root).next;
}

/** Insert at `index` (clamped) and make the tab active. */
export function insertTab(group: Group, tab: Tab, index: number): Group {
  const tabs = [...group.tabs];
  tabs.splice(Math.max(0, Math.min(index, tabs.length)), 0, tab);
  return { ...group, tabs, activeId: tab.id };
}

/** Remove a tab; if it was active the tab that takes its slot (else the previous one) is. */
export function removeTab(group: Group, tabId: string): Group {
  const i = group.tabs.findIndex((t) => t.id === tabId);
  if (i === -1) return group;
  const tabs = group.tabs.filter((t) => t.id !== tabId);
  const activeId =
    group.activeId === tabId ? ((tabs[i] ?? tabs[i - 1])?.id ?? null) : group.activeId;
  return { ...group, tabs, activeId };
}

export const mapTab = (group: Group, tabId: string, fn: (t: Tab) => Tab): Group => ({
  ...group,
  tabs: group.tabs.map((t) => (t.id === tabId ? fn(t) : t)),
});
