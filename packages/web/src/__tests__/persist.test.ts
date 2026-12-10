import { beforeEach, describe, expect, it } from 'vitest';
import {
  LAYOUT_KEY,
  LAYOUT_KEY_V2,
  decodeLayout,
  encodeLayout,
  loadLayout,
  saveLayout,
} from '../layout/persist.js';
import { LayoutCorruptError } from '../layout/read.js';
import { current, newTab, push, setDirty } from '../model/tab.js';
import { groupsOf } from '../model/tree.js';
import type { Layout } from '../model/types.js';
import single from './fixtures/layout-v2-single.json';
import { chat, file, group, layout, split } from './layoutFixtures.js';

beforeEach(() => localStorage.clear());

const sample = (): Layout => {
  const g1 = group('g1', [chat('a'), file('a', '/x')], 1);
  const g1b = {
    ...g1,
    tabs: g1.tabs.map((t, i) => (i === 1 ? { ...setDirty(t, true), pendingSeq: 3 } : t)),
  };
  return layout(split('s', 'row', g1b, group('g2', [chat('c')])), 'g2');
};

describe('save and load', () => {
  it('round trips, without transient state', () => {
    saveLayout(localStorage, sample());
    const out = loadLayout(localStorage);
    const tabs = groupsOf(out.root).flatMap((g) => g.tabs);
    expect(tabs.map(current)).toEqual([chat('a'), file('a', '/x'), chat('c')]);
    expect(tabs.some((t) => t.dirty)).toBe(false);
    expect(tabs[1]!.pendingSeq).toBe(3);
    expect(out.focusedGroupId).toBe('g2');
    expect(localStorage.getItem(LAYOUT_KEY)).toContain('"v":3');
  });

  it('writes only the last 20 history entries per tab', () => {
    let t = newTab(chat('c0'));
    for (let i = 1; i < 60; i++) t = push(t, chat(`c${i}`));
    saveLayout(localStorage, layout({ ...group('g', []), tabs: [t], activeId: t.id }, 'g'));
    const back = groupsOf(loadLayout(localStorage).root)[0]!.tabs[0]!;
    expect(back.entries).toHaveLength(20);
    expect(current(back)).toEqual(chat('c59'));
  });

  it('starts with one empty group when nothing is stored', () => {
    const out = loadLayout(localStorage);
    expect(groupsOf(out.root)).toHaveLength(1);
    expect(groupsOf(out.root)[0]!.tabs).toEqual([]);
    expect(out.focusedGroupId).toBe(out.root.id);
  });
});

describe('v2 on disk', () => {
  it('is migrated when there is no v3, and left untouched', () => {
    const raw = JSON.stringify(single);
    localStorage.setItem(LAYOUT_KEY_V2, raw);
    const out = loadLayout(localStorage);
    expect(groupsOf(out.root)[0]!.tabs.map(current)[0]).toEqual(chat('c1'));
    expect(localStorage.getItem(LAYOUT_KEY_V2)).toBe(raw);
    expect(localStorage.getItem(LAYOUT_KEY)).toBeNull();
  });

  it('is ignored once a v3 exists', () => {
    localStorage.setItem(LAYOUT_KEY_V2, JSON.stringify(single));
    saveLayout(localStorage, sample());
    expect(groupsOf(loadLayout(localStorage).root).map((g) => g.id)).toEqual(['g1', 'g2']);
  });

  it('a corrupt v2 is loud, not an empty start', () => {
    localStorage.setItem(LAYOUT_KEY_V2, '{"groups": 3}');
    expect(() => loadLayout(localStorage)).toThrow(LayoutCorruptError);
  });
});

describe('corruption is loud', () => {
  interface Raw {
    v: number;
    focusedGroupId: string;
    root: {
      children: {
        size: unknown;
        node: { type: string; activeId: string; tabs: { at: number; entries: unknown[] }[] };
      }[];
    };
  }
  const mutated = (edit: (l: Raw) => unknown): unknown => {
    const l = JSON.parse(encodeLayout(sample())) as Raw;
    edit(l);
    return l;
  };

  it('rejects text that is not JSON, carrying it', () => {
    localStorage.setItem(LAYOUT_KEY, '{oops');
    try {
      loadLayout(localStorage);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(LayoutCorruptError);
      expect((e as LayoutCorruptError).value).toBe('{oops');
    }
  });

  it.each([
    ['another version', (l: Raw) => (l.v = 4), /\$\.v/],
    [
      'an unknown node type',
      (l: Raw) => (l.root.children[0]!.node.type = 'pane'),
      /children\[0\]\.node\.type/,
    ],
    [
      'an invalid ref',
      (l: Raw) => (l.root.children[0]!.node.tabs[0]!.entries[0] = { kind: 'chat' }),
      /tabs\[0\]\.entries\[0\]/,
    ],
    [
      'a cursor outside the history',
      (l: Raw) => (l.root.children[0]!.node.tabs[0]!.at = 5),
      /tabs\[0\]\.at/,
    ],
    [
      'an active tab that is not in the group',
      (l: Raw) => (l.root.children[0]!.node.activeId = 'x'),
      /activeId/,
    ],
    ['a split with one child', (l: Raw) => l.root.children.pop(), /needs two children/],
    ['a focused group that does not exist', (l: Raw) => (l.focusedGroupId = 'x'), /names no group/],
    ['a non-numeric size', (l: Raw) => (l.root.children[0]!.size = 'big'), /size/],
  ])('rejects %s', (_, edit, path) => {
    expect(() => decodeLayout(mutated(edit))).toThrow(LayoutCorruptError);
    expect(() => decodeLayout(mutated(edit))).toThrow(path);
  });
});
