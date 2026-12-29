// Readers for untyped stored JSON. Each throws LayoutCorruptError naming where it went wrong.

export class LayoutCorruptError extends Error {
  constructor(
    readonly path: string,
    readonly value: unknown,
    why: string,
  ) {
    super(`Saved layout is unreadable at ${path}: ${why}`);
    this.name = 'LayoutCorruptError';
  }
}

export function corrupt(path: string, value: unknown, why: string): never {
  throw new LayoutCorruptError(path, value, why);
}

export function rec(v: unknown, path: string): Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : corrupt(path, v, 'expected an object');
}

export function arr(v: unknown, path: string): unknown[] {
  return Array.isArray(v) ? v : corrupt(path, v, 'expected an array');
}

export function str(v: unknown, path: string): string {
  return typeof v === 'string' ? v : corrupt(path, v, 'expected a string');
}

export function num(v: unknown, path: string): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : corrupt(path, v, 'expected a number');
}

/** A split tree whose leaves are `G`; the stored shapes differ only in their leaves. */
export type Tree<G> =
  | G
  | {
      type: 'split';
      id: string;
      dir: 'row' | 'column';
      children: { node: Tree<G>; size: number }[];
    };

export function readTree<G>(
  v: unknown,
  path: string,
  leafType: string,
  leaf: (n: Record<string, unknown>, id: string, path: string) => G,
): Tree<G> {
  const n = rec(v, path);
  const id = str(n['id'], `${path}.id`);
  if (n['type'] === leafType) return leaf(n, id, path);
  if (n['type'] !== 'split')
    return corrupt(`${path}.type`, n['type'], `expected ${leafType} or split`);
  const dir = n['dir'];
  if (dir !== 'row' && dir !== 'column') corrupt(`${path}.dir`, dir, 'expected row or column');
  const children = arr(n['children'], `${path}.children`).map((c, i) => {
    const child = rec(c, `${path}.children[${i}]`);
    return {
      node: readTree(child['node'], `${path}.children[${i}].node`, leafType, leaf),
      size: num(child['size'], `${path}.children[${i}].size`),
    };
  });
  if (children.length < 2) corrupt(`${path}.children`, children, 'a split needs two children');
  return { type: 'split', id, dir, children };
}
