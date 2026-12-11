import { describe, expect, it } from 'vitest';
import {
  LAYOUT_KEY,
  decodeLayout,
  encodeLayout,
  loadLayout,
  saveLayout,
} from '../layout/persist.js';
import { closeGroup, moveTab } from '../model/close.js';
import { commit } from '../model/commit.js';
import { place } from '../model/place.js';
import { focusedRef, tabsOf, visibleRefs } from '../model/select.js';
import { groupsOf } from '../model/tree.js';
import type { Layout } from '../model/types.js';
import { newDraft } from '../model/workspace.js';
import { chat, group, layout, split, ws } from './layoutFixtures.js';

const GROUPS = 20;
const PER_GROUP = 50;

/** 20 groups in a row, each on a workspace of 50 chat tabs. */
function big(): Layout {
  const ids = Array.from({ length: GROUPS }, (_, g) => g);
  return layout(
    split('row', 'row', ...ids.map((g) => group(`g${g}`, `w${g}`))),
    'g0',
    ...ids.map((g) =>
      ws(
        `w${g}`,
        Array.from({ length: PER_GROUP }, (_, i) => chat(`c${g}-${i}`)),
      ),
    ),
  );
}

const ms = (fn: () => void): number => {
  const start = performance.now();
  fn();
  return performance.now() - start;
};

describe('1000 tabs in 20 groups', () => {
  const base = big();

  it('has the size we mean to test', () => {
    expect(groupsOf(base.root)).toHaveLength(GROUPS);
    expect(tabsOf(base)).toHaveLength(1000);
  });

  it('opens 1000 more refs one after another well inside a second, leaving nothing behind', () => {
    let l = base;
    const t = ms(() => {
      for (let i = 0; i < 500; i++) l = commit(place(l, chat(`n${i}`), 'open'), true);
      for (let i = 500; i < 1000; i++) l = commit(place(l, chat(`n${i}`), 'add'), true);
    });
    expect(t).toBeLessThan(1000);
    expect(tabsOf(l).length).toBeLessThan(1000 + 500 + 100);
    expect(Object.keys(l.workspaces).length).toBeLessThanOrEqual(GROUPS + l.history.entries.length);
  });

  it('moves, closes and groups at scale', () => {
    const t = ms(() => {
      let l = base;
      for (let i = 0; i < 100; i++)
        l = moveTab(l, `w${i % GROUPS}-t${1 + Math.floor(i / GROUPS)}`, {
          groupId: `g${(i + 1) % GROUPS}`,
          index: 3,
        });
      for (let i = 0; i < GROUPS - 1; i++) l = closeGroup(l, `g${i}`);
      l = place(l, newDraft(), 'group');
      expect(groupsOf(l.root)).toHaveLength(2);
    });
    expect(t).toBeLessThan(300);
  });

  it('selectors stay cheap', () => {
    const t = ms(() => {
      for (let i = 0; i < 1000; i++) {
        visibleRefs(base);
        focusedRef(base);
      }
    });
    expect(t).toBeLessThan(150);
  });

  it('a change in one group leaves the other 19 workspaces untouched by identity', () => {
    const after = place(base, chat('fresh'), 'add');
    const changed = Object.keys(after.workspaces).filter(
      (id) => after.workspaces[id] !== base.workspaces[id],
    );
    expect(changed).toEqual(['w0']);
    expect(after.root).toBe(base.root);
  });

  it('synchronous persistence is cheap enough: save and load at 1000 tabs', () => {
    const save = ms(() => {
      for (let i = 0; i < 20; i++) saveLayout(localStorage, base);
    });
    const size = localStorage.getItem(LAYOUT_KEY)!.length;
    const load = ms(() => {
      for (let i = 0; i < 20; i++) loadLayout(localStorage);
    });
    expect(decodeLayout(JSON.parse(encodeLayout(base))).root).toBeDefined();
    expect(loadLayout(localStorage).workspaces['w3']!.tabs[7]!.ref).toEqual(chat('c3-7'));
    expect(size).toBeLessThan(500_000);
    expect(save / 20).toBeLessThan(25);
    expect(load / 20).toBeLessThan(25);
  });
});
