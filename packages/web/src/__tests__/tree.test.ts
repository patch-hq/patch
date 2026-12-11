import { describe, expect, it } from 'vitest';
import {
  emptyGroup,
  groupsOf,
  insertTab,
  normalise,
  removeGroup,
  removeTab,
  resize,
  rightNeighbour,
  splitGroup,
  MIN_PANE_FRACTION,
} from '../model/tree.js';
import type { Node, Split } from '../model/types.js';
import { chat, group, split } from './layoutFixtures.js';

const ids = (n: Node): string[] => groupsOf(n).map((g) => g.id);
const sizes = (n: Node): number[] => (n.type === 'split' ? n.children.map((c) => c.size) : []);
const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);

function assertInvariants(n: Node): void {
  if (n.type === 'group') return;
  expect(n.children.length).toBeGreaterThanOrEqual(2);
  expect(sum(sizes(n))).toBeCloseTo(1);
  for (const c of n.children) {
    if (c.node.type === 'split') expect(c.node.dir).not.toBe(n.dir);
    assertInvariants(c.node);
  }
}

describe('splitGroup', () => {
  it('wraps a lone group in a split, new group on the chosen side', () => {
    const out = splitGroup(group('a', []), 'a', 'right', group('b', []));
    expect(ids(out)).toEqual(['a', 'b']);
    expect(out).toMatchObject({ type: 'split', dir: 'row' });
    expect(sizes(out)).toEqual([0.5, 0.5]);
  });

  it.each([
    ['left', ['b', 'a'], 'row'],
    ['top', ['b', 'a'], 'column'],
    ['bottom', ['a', 'b'], 'column'],
  ] as const)('%s puts the new group in order %j on a %s split', (edge, order, dir) => {
    const out = splitGroup(group('a', []), 'a', edge, group('b', []));
    expect(ids(out)).toEqual(order);
    expect((out as Split).dir).toBe(dir);
  });

  it('adds a sibling, not a nested split, when the parent runs the same way', () => {
    const root = split('s', 'row', group('a', []), group('b', []));
    const out = splitGroup(root, 'a', 'right', group('c', []));
    expect(ids(out)).toEqual(['a', 'c', 'b']);
    expect((out as Split).children).toHaveLength(3);
    expect(sizes(out)).toEqual([0.25, 0.25, 0.5]);
    assertInvariants(out);
  });

  it('nests when the parent runs the other way', () => {
    const root = split('s', 'row', group('a', []), group('b', []));
    const out = splitGroup(root, 'a', 'bottom', group('c', []));
    expect(ids(out)).toEqual(['a', 'c', 'b']);
    expect((out as Split).children[0]!.node).toMatchObject({ type: 'split', dir: 'column' });
    assertInvariants(out);
  });
});

describe('removeGroup', () => {
  it('returns null for the only group', () => {
    expect(removeGroup(group('a', []), 'a')).toBeNull();
  });

  it('collapses a split left with one child', () => {
    const out = removeGroup(split('s', 'row', group('a', []), group('b', [])), 'a');
    expect(out).toMatchObject({ type: 'group', id: 'b' });
  });

  it('shares the freed space out in proportion', () => {
    const root: Split = {
      type: 'split',
      id: 's',
      dir: 'row',
      children: [
        { node: group('a', []), size: 0.5 },
        { node: group('b', []), size: 0.3 },
        { node: group('c', []), size: 0.2 },
      ],
    };
    expect(sizes(removeGroup(root, 'a')!)).toEqual([0.6, 0.4]);
  });

  it('flattens a collapsed split that now runs the same way as its parent', () => {
    const root = split(
      'r',
      'row',
      split('c', 'column', split('r2', 'row', group('a', []), group('b', [])), group('x', [])),
      group('d', []),
    );
    const out = removeGroup(root, 'x')!;
    expect(ids(out)).toEqual(['a', 'b', 'd']);
    expect((out as Split).children).toHaveLength(3);
    assertInvariants(out);
  });
});

describe('normalise', () => {
  it('flattens same-axis nesting, collapses single children and renormalises sizes', () => {
    const messy: Node = {
      type: 'split',
      id: 'r',
      dir: 'row',
      children: [
        {
          node: {
            type: 'split',
            id: 'inner',
            dir: 'row',
            children: [
              { node: group('a', []), size: 1 },
              { node: group('b', []), size: 3 },
            ],
          },
          size: 2,
        },
        {
          node: {
            type: 'split',
            id: 'one',
            dir: 'column',
            children: [{ node: group('c', []), size: 1 }],
          },
          size: 2,
        },
      ],
    };
    const out = normalise(messy);
    expect(ids(out)).toEqual(['a', 'b', 'c']);
    expect(sizes(out)).toEqual([0.125, 0.375, 0.5]);
    assertInvariants(out);
  });

  it('rejects a split with no children', () => {
    expect(() => normalise({ type: 'split', id: 's', dir: 'row', children: [] })).toThrow(
      /no children/,
    );
  });
});

describe('resize', () => {
  const root = split('s', 'row', group('a', []), group('b', []), group('c', []));

  it('moves the divider between two neighbours and leaves the third', () => {
    expect(sizes(resize(root, 's', 0, 0.1)).map((x) => +x.toFixed(3))).toEqual([
      0.433, 0.233, 0.333,
    ]);
  });

  it('stops a child at the minimum fraction', () => {
    const out = resize(root, 's', 0, 1);
    expect(sizes(out)[1]).toBeCloseTo(MIN_PANE_FRACTION);
    expect(sum(sizes(out))).toBeCloseTo(1);
    expect(sizes(resize(root, 's', 0, -1))[0]).toBeCloseTo(MIN_PANE_FRACTION);
  });

  it('lets 20 equal groups still be resized', () => {
    const crowded = split('s', 'row', ...Array.from({ length: 20 }, (_, i) => group(`g${i}`, [])));
    const out = sizes(resize(crowded, 's', 3, -0.2));
    expect(out[3]).toBeCloseTo(0.025);
    expect(out[4]).toBeCloseTo(0.075);
  });

  it('lets a child already below the floor grow but not shrink', () => {
    const tiny: Split = {
      type: 'split',
      id: 's',
      dir: 'row',
      children: [
        { node: group('a', []), size: 0.01 },
        { node: group('b', []), size: 0.99 },
      ],
    };
    expect(sizes(resize(tiny, 's', 0, -0.5))[0]).toBeCloseTo(0.01);
    expect(sizes(resize(tiny, 's', 0, 0.1))[0]).toBeCloseTo(0.11);
  });

  it('finds a nested split and rejects a divider that does not exist', () => {
    const nested = split(
      'r',
      'row',
      group('a', []),
      split('c', 'column', group('b', []), group('d', [])),
    );
    expect(sizes((resize(nested, 'c', 0, 0.2) as Split).children[1]!.node)[0]).toBeCloseTo(0.7);
    expect(() => resize(root, 's', 2, 0.1)).toThrow(/no divider/);
  });
});

describe('rightNeighbour', () => {
  const root = split(
    'r',
    'row',
    group('a', []),
    split('c', 'column', group('b', []), group('d', [])),
    group('e', []),
  );

  it.each([
    ['a', 'b'],
    ['b', 'e'],
    ['d', 'e'],
    ['e', null],
  ])('right of %s is %s', (id, expected) => {
    expect(rightNeighbour(root, id)?.id ?? null).toBe(expected);
  });

  it('ignores a column neighbour', () => {
    expect(rightNeighbour(split('c', 'column', group('a', []), group('b', [])), 'a')).toBeNull();
  });
});

describe('tabs in a group', () => {
  const g = group('g', [chat('a'), chat('b'), chat('c')], 1);

  it('insertTab activates the new tab and clamps the index', () => {
    const t = group('x', [chat('n')]).tabs[0]!;
    expect(insertTab(g, t, 1).tabs.map((x) => x.id)).toEqual(['g-t0', 'x-t0', 'g-t1', 'g-t2']);
    expect(insertTab(g, t, 99).tabs.at(-1)).toBe(t);
    expect(insertTab(g, t, 0).activeId).toBe('x-t0');
  });

  it('removeTab activates the tab that takes the slot, else the previous', () => {
    expect(removeTab(g, 'g-t1').activeId).toBe('g-t2');
    expect(removeTab(group('g', [chat('a'), chat('b')], 1), 'g-t1').activeId).toBe('g-t0');
    expect(removeTab(g, 'g-t0').activeId).toBe('g-t1');
    expect(removeTab(group('g', [chat('a')]), 'g-t0').activeId).toBeNull();
  });

  it('emptyGroup has no active tab', () => {
    expect(emptyGroup()).toMatchObject({ tabs: [], activeId: null });
  });
});
