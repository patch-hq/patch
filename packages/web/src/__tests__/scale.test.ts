import { describe, expect, it } from 'vitest';
import {
  LAYOUT_KEY,
  decodeLayout,
  encodeLayout,
  loadLayout,
  saveLayout,
} from '../layout/persist.js';
import { applyPlan, place } from '../model/place.js';
import { findByRef, focusedRef, visibleRefs } from '../model/select.js';
import { current, newTab, push } from '../model/tab.js';
import {
  findGroup,
  groupsOf,
  insertTab,
  removeGroup,
  removeTab,
  splitGroup,
  updateGroup,
} from '../model/tree.js';
import type { Layout, Node } from '../model/types.js';
import { chat, group, split } from './layoutFixtures.js';

const GROUPS = 20;
const PER_GROUP = 50;

/** 20 groups in a row, 50 chat tabs each, every tab with a short history. */
function big(): Layout {
  const groups = Array.from({ length: GROUPS }, (_, g) => {
    const base = group(`g${g}`, []);
    const tabs = Array.from({ length: PER_GROUP }, (_, i) => {
      const n = g * PER_GROUP + i;
      return push(push(newTab(chat(`c${n}`), `t${n}`), chat(`h${n}a`)), chat(`h${n}b`));
    });
    return { ...base, tabs, activeId: tabs[0]!.id };
  });
  return { root: split('row', 'row', ...groups), focusedGroupId: 'g0' };
}

const ms = (fn: () => void): number => {
  const start = performance.now();
  fn();
  return performance.now() - start;
};

describe('1000 tabs in 20 groups', () => {
  const layout = big();

  it('has the size we mean to test', () => {
    expect(groupsOf(layout.root)).toHaveLength(GROUPS);
    expect(groupsOf(layout.root).reduce((n, g) => n + g.tabs.length, 0)).toBe(1000);
  });

  it('opens 1000 more refs one after another well inside a second', () => {
    let l = layout;
    const t = ms(() => {
      for (let i = 0; i < 1000; i++)
        l = applyPlan(l, place(l, chat(`n${i}`), i % 2 ? 'here' : 'tab'));
    });
    expect(groupsOf(l.root).reduce((n, g) => n + g.tabs.length, 0)).toBe(1500);
    expect(t).toBeLessThan(1000);
  });

  it('answers every “already open?” question from the index, 1000 times, in a blink', () => {
    const t = ms(() => {
      for (let i = 0; i < 1000; i++) expect(findByRef(layout, chat(`h${i}b`))).toBeDefined();
    });
    expect(t).toBeLessThan(150);
  });

  it('moves, splits and closes at scale', () => {
    const t = ms(() => {
      let root: Node = layout.root;
      for (let i = 0; i < 100; i++) {
        const from = findGroup(root, `g${i % GROUPS}`)!;
        const tab = from.tabs[0]!;
        root = updateGroup(root, from.id, (g) => removeTab(g, tab.id));
        root = updateGroup(root, `g${(i + 1) % GROUPS}`, (g) => insertTab(g, tab, 3));
      }
      for (let i = 0; i < GROUPS - 1; i++) root = removeGroup(root, `g${i}`)!;
      root = splitGroup(root, `g${GROUPS - 1}`, 'right', group('x', []));
      expect(groupsOf(root)).toHaveLength(2);
    });
    expect(t).toBeLessThan(300);
  });

  it('selectors stay cheap', () => {
    const t = ms(() => {
      for (let i = 0; i < 1000; i++) {
        visibleRefs(layout);
        focusedRef(layout);
      }
    });
    expect(t).toBeLessThan(150);
  });

  it('a change in one group leaves the other 19 untouched by identity', () => {
    const after = applyPlan(layout, place(layout, chat('fresh'), 'tab'));
    const before = groupsOf(layout.root);
    const next = groupsOf(after.root);
    expect(next.filter((g, i) => g !== before[i]).map((g) => g.id)).toEqual(['g0']);
  });

  it('synchronous persistence is cheap enough: save and load at 1000 tabs', () => {
    const save = ms(() => {
      for (let i = 0; i < 20; i++) saveLayout(localStorage, layout);
    });
    const size = localStorage.getItem(LAYOUT_KEY)!.length;
    const load = ms(() => {
      for (let i = 0; i < 20; i++) loadLayout(localStorage);
    });
    expect(decodeLayout(JSON.parse(encodeLayout(layout))).root).toBeDefined();
    expect(current(groupsOf(loadLayout(localStorage).root)[3]!.tabs[7]!)).toEqual(chat('h157b'));
    expect(size).toBeLessThan(500_000);
    expect(save / 20).toBeLessThan(25);
    expect(load / 20).toBeLessThan(25);
  });
});
