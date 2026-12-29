// Pure operations on a split tree, whether its leaves are the window's groups or one group's
// panes. Invariants held by every function here:
// a split has at least two children, no split has a child split on its own axis,
// and a split's sizes sum to 1.
import type { Edge, Group, Leaf, Node, Split } from './types.js';

export const MIN_PANE_FRACTION = 0.12;

export const newGroup = (workspaceId: string): Group => ({
  type: 'group',
  id: crypto.randomUUID(),
  workspaceId,
});

export function leavesOf<L extends Leaf>(node: Node<L>): L[] {
  return node.type === 'split' ? node.children.flatMap((c) => leavesOf(c.node)) : [node];
}

export const groupsOf = (node: Node): Group[] => leavesOf(node);

export const findLeaf = <L extends Leaf>(node: Node<L>, id: string): L | undefined =>
  leavesOf(node).find((leaf) => leaf.id === id);

export const findGroup = (node: Node, id: string): Group | undefined => findLeaf(node, id);

/** How many leaves stand side by side at the tree's widest, counting each leaf as `across` says. */
export function columnsOf<L extends Leaf>(node: Node<L>, across: (leaf: L) => number): number {
  if (node.type !== 'split') return across(node);
  const columns = node.children.map((c) => columnsOf(c.node, across));
  return node.dir === 'row' ? columns.reduce((n, c) => n + c, 0) : Math.max(...columns);
}

/** The leaf to the right of `id` within its row split, if any. */
export function rightNeighbour<L extends Leaf>(node: Node<L>, id: string): L | undefined {
  if (node.type !== 'split') return undefined;
  const i = node.children.findIndex((c) => findLeaf(c.node, id));
  if (i < 0) return undefined;
  const inside = rightNeighbour(node.children[i]!.node, id);
  const sibling = node.dir === 'row' ? node.children[i + 1] : undefined;
  return inside ?? (sibling ? leavesOf(sibling.node)[0] : undefined);
}

/** A split of `children`, restored to the invariants: same-axis child splits are
 *  absorbed, sizes sum to 1, and fewer than two children is no split at all. */
function build<L extends Leaf>(
  id: string,
  dir: Split['dir'],
  children: Split<L>['children'],
): Node<L> | null {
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
export function normalise<L extends Leaf>(node: Node<L>): Node<L> {
  if (node.type !== 'split') return node;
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

/** Remove a leaf. Null when it was the only one. */
export function removeLeaf<L extends Leaf>(node: Node<L>, id: string): Node<L> | null {
  if (node.type !== 'split') return node.id === id ? null : node;
  const children = node.children.flatMap((c) => {
    const next = removeLeaf(c.node, id);
    return next === null ? [] : [{ ...c, node: next }];
  });
  return build(node.id, node.dir, children);
}

/** Put `leaf` beside `targetId` on `edge`. A same-axis parent gains a sibling; otherwise
 *  the target is wrapped in a new split. The new leaf takes half the target's share. */
export function splitLeaf<L extends Leaf>(
  node: Node<L>,
  targetId: string,
  edge: Edge,
  leaf: L,
): Split<L> {
  const dir: Split['dir'] = edge === 'left' || edge === 'right' ? 'row' : 'column';
  const before = edge === 'left' || edge === 'top';
  const wrap = (target: Node<L>): Split<L> => ({
    type: 'split',
    id: crypto.randomUUID(),
    dir,
    children: before
      ? [
          { node: leaf, size: 0.5 },
          { node: target, size: 0.5 },
        ]
      : [
          { node: target, size: 0.5 },
          { node: leaf, size: 0.5 },
        ],
  });
  const visit = (n: Node<L>): Node<L> => {
    if (n.type !== 'split') return n.id === targetId ? wrap(n) : n;
    const at = n.dir === dir ? n.children.findIndex((c) => c.node.id === targetId) : -1;
    if (at >= 0 && n.children[at]!.node.type !== 'split') {
      const target = n.children[at]!;
      const half = target.size / 2;
      const added = { node: leaf, size: half };
      const kept = { ...target, size: half };
      const children = [...n.children];
      children.splice(at, 1, ...(before ? [added, kept] : [kept, added]));
      return build(n.id, n.dir, children)!;
    }
    const children = n.children.map((c) => ({ ...c, node: visit(c.node) }));
    return build(n.id, n.dir, children)!;
  };
  const out = visit(node);
  if (out.type !== 'split') throw new Error(`${targetId} is not in the tree`);
  return out;
}

/** Drag the divider after child `index`: it and the next child trade `delta`. A child
 *  never shrinks below MIN_PANE_FRACTION (less in a crowded split), nor below its size if already smaller. */
export function resize<L extends Leaf>(
  node: Node<L>,
  splitId: string,
  index: number,
  delta: number,
): Node<L> {
  if (node.type !== 'split') return node;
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
