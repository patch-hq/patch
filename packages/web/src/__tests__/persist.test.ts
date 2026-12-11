import { beforeEach, describe, expect, it } from 'vitest';
import {
  LAYOUT_KEY,
  LAYOUT_KEY_V2,
  LAYOUT_KEY_V3,
  decodeLayout,
  encodeLayout,
  loadLayout,
  saveLayout,
} from '../layout/persist.js';
import { LayoutCorruptError } from '../layout/read.js';
import { focusedSubject, tabsOf } from '../model/select.js';
import { groupsOf } from '../model/tree.js';
import type { Layout } from '../model/types.js';
import single from './fixtures/layout-v2-single.json';
import { chat, file, group, layout, split, ws } from './layoutFixtures.js';
import { v3, v3Group, v3Tab } from './legacyPayloads.js';

beforeEach(() => localStorage.clear());

const sample = (): Layout => {
  const a = ws('wa', [chat('a'), file('a', '/x')], 1);
  const withState = {
    ...a,
    tabs: a.tabs.map((t, i) => (i === 1 ? { ...t, dirty: true, pendingSeq: 3 } : t)),
  };
  return layout(
    split('s', 'row', group('g1', 'wa'), group('g2', 'wc')),
    'g2',
    withState,
    ws('wc', [chat('c')]),
    ws('wp', [chat('p'), file('p', '/y')]),
  );
};

describe('save and load', () => {
  it('round trips workspaces, parked ones and history, without transient state', () => {
    saveLayout(localStorage, sample());
    const out = loadLayout(localStorage);
    expect(Object.keys(out.workspaces).sort()).toEqual(['wa', 'wc', 'wp']);
    expect(tabsOf(out).some((t) => t.dirty)).toBe(false);
    expect(out.workspaces['wa']!.tabs[1]!.pendingSeq).toBe(3);
    expect(out.focusedGroupId).toBe('g2');
    expect(out.history).toEqual(sample().history);
    expect(localStorage.getItem(LAYOUT_KEY)).toContain('"v":4');
  });

  it('starts with one new-chat group when nothing is stored', () => {
    const out = loadLayout(localStorage);
    expect(groupsOf(out.root)).toHaveLength(1);
    expect(focusedSubject(out)).toMatchObject({ kind: 'newChat' });
  });
});

describe('older layouts on disk', () => {
  it('v3 is converted when there is no v4, and left untouched', () => {
    const raw = JSON.stringify(v3(v3Group('g', [v3Tab('t', chat('a'))]), 'g'));
    localStorage.setItem(LAYOUT_KEY_V3, raw);
    expect(focusedSubject(loadLayout(localStorage))).toEqual(chat('a'));
    expect(localStorage.getItem(LAYOUT_KEY_V3)).toBe(raw);
    expect(localStorage.getItem(LAYOUT_KEY)).toBeNull();
  });

  it('v2 is converted when there is neither, and left untouched', () => {
    const raw = JSON.stringify(single);
    localStorage.setItem(LAYOUT_KEY_V2, raw);
    expect(focusedSubject(loadLayout(localStorage))).toEqual(chat('c1'));
    expect(localStorage.getItem(LAYOUT_KEY_V2)).toBe(raw);
  });

  it('v4 wins over v3, v3 over v2', () => {
    localStorage.setItem(LAYOUT_KEY_V2, JSON.stringify(single));
    localStorage.setItem(
      LAYOUT_KEY_V3,
      JSON.stringify(v3(v3Group('g', [v3Tab('t', chat('a'))]), 'g')),
    );
    expect(focusedSubject(loadLayout(localStorage))).toEqual(chat('a'));
    saveLayout(localStorage, sample());
    expect(groupsOf(loadLayout(localStorage).root).map((g) => g.id)).toEqual(['g1', 'g2']);
  });

  it('a corrupt v3 is loud, not an empty start', () => {
    localStorage.setItem(LAYOUT_KEY_V3, '{"v":3,"root":3}');
    expect(() => loadLayout(localStorage)).toThrow(LayoutCorruptError);
  });
});

describe('corruption is loud', () => {
  type Raw = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const mutated = (edit: (l: Raw) => void): unknown => {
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
    ['another version', (l: Raw) => (l['v'] = 3), /\$\.v/],
    ['an unknown node type', (l: Raw) => (l['root'].children[0].node.type = 'pane'), /node\.type/],
    [
      'a group showing no workspace',
      (l: Raw) => (l['root'].children[0].node.workspaceId = 'x'),
      /missing workspace/,
    ],
    [
      'one workspace shown twice',
      (l: Raw) => (l['root'].children[1].node.workspaceId = 'wa'),
      /shown twice/,
    ],
    [
      'two workspaces for one subject',
      (l: Raw) => (l['workspaces'][2].subject = l['workspaces'][1].subject),
      /two workspaces/,
    ],
    [
      'an invalid ref',
      (l: Raw) => (l['workspaces'][0].tabs[0].ref = { kind: 'chat' }),
      /tabs\[0\]\.ref/,
    ],
    [
      'an active tab outside the workspace',
      (l: Raw) => (l['workspaces'][0].activeId = 'x'),
      /no active tab/,
    ],
    ['a workspace with no tabs', (l: Raw) => (l['workspaces'][0].tabs = []), /no tabs/],
    [
      'a tab in two places',
      (l: Raw) => {
        l['workspaces'][1].tabs[0].id = 'wa-t0';
        l['workspaces'][1].activeId = 'wa-t0';
      },
      /two places/,
    ],
    ['a split with one child', (l: Raw) => l['root'].children.pop(), /needs two children/],
    [
      'a focused group that does not exist',
      (l: Raw) => (l['focusedGroupId'] = 'x'),
      /focused group/,
    ],
    ['history cursor outside the history', (l: Raw) => (l['history'].at = 9), /cursor/],
    [
      'history pointing at a missing tab',
      (l: Raw) => (l['history'].entries[0].tabId = 'x'),
      /missing tab/,
    ],
    ['a non-numeric size', (l: Raw) => (l['root'].children[0].size = 'big'), /size/],
  ])('rejects %s', (_, edit, why) => {
    expect(() => decodeLayout(mutated(edit))).toThrow(LayoutCorruptError);
    expect(() => decodeLayout(mutated(edit))).toThrow(why);
  });
});
