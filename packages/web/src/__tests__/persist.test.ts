import { beforeEach, describe, expect, it } from 'vitest';
import {
  LAYOUT_KEY,
  decodeLayout,
  encodeLayout,
  loadLayout,
  saveLayout,
} from '../layout/persist.js';
import { LayoutCorruptError } from '../layout/read.js';
import { closeTabs } from '../model/close.js';
import { focusedSubject, tabsOf } from '../model/select.js';
import { groupsOf } from '../model/tree.js';
import type { Layout, Ref } from '../model/types.js';
import { chat, view, group, layout, split, ws } from './layoutFixtures.js';

beforeEach(() => localStorage.clear());

const sample = (): Layout => {
  const a = ws('wa', [chat('a'), view('a', '/x')], 1);
  const withState = {
    ...a,
    tabs: a.tabs.map((t, i) => (i === 1 ? { ...t, dirty: true, pendingSeq: 3 } : t)),
  };
  return layout(
    split('s', 'row', group('g1', 'wa'), group('g2', 'wc')),
    'g2',
    withState,
    ws('wc', [chat('c')]),
    ws('wp', [chat('p'), view('p', '/y')]),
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

  it('keeps the closed tabs, and reads a layout saved before they were kept', () => {
    const closed = closeTabs(sample(), ['wa-t1']);
    saveLayout(localStorage, closed);
    expect(loadLayout(localStorage).closed).toEqual(closed.closed);
    const { closed: _, ...older } = JSON.parse(encodeLayout(closed)) as Record<string, unknown>;
    expect(decodeLayout(older).closed).toEqual([]);
  });

  it('starts with one new-chat group when nothing is stored', () => {
    const out = loadLayout(localStorage);
    expect(groupsOf(out.root)).toHaveLength(1);
    expect(focusedSubject(out)).toMatchObject({ kind: 'newChat' });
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
    [
      'a split of a tab the workspace does not have',
      (l: Raw) =>
        (l['workspaces'][0].splits = [
          {
            type: 'split',
            id: 'p',
            dir: 'row',
            children: ['wa-t0', 'x'].map((id) => ({ node: { type: 'pane', id }, size: 0.5 })),
          },
        ]),
      /splits a missing tab/,
    ],
    ['a non-numeric size', (l: Raw) => (l['root'].children[0].size = 'big'), /size/],
  ])('rejects %s', (_, edit, why) => {
    expect(() => decodeLayout(mutated(edit))).toThrow(LayoutCorruptError);
    expect(() => decodeLayout(mutated(edit))).toThrow(why);
  });
});

describe('pages the Inbox replaced', () => {
  // Saved by a release that still had Triage and Waiting, so not a Layout this one can type.
  const saved = (...kinds: string[]): unknown => {
    const pages = kinds.map((kind, i) => ws(`w${i}`, [{ kind } as unknown as Ref]));
    const root =
      pages.length === 1
        ? group('g0', 'w0')
        : split('s', 'row', group('g0', 'w0'), group('g1', 'w1'));
    return JSON.parse(encodeLayout(layout(root, 'g0', ...pages)));
  };

  it('opens a saved Triage or Waiting tab, and its Back entry, as the Inbox', () => {
    for (const kind of ['triage', 'waiting']) {
      const out = decodeLayout(saved(kind));
      expect(focusedSubject(out)).toEqual({ kind: 'inbox' });
      expect(out.history.entries.map((e) => e.ref)).toEqual([{ kind: 'inbox' }]);
    }
  });

  it('keeps one Inbox when several were open: the others become new chats', () => {
    const out = decodeLayout(saved('triage', 'waiting'));
    expect(tabsOf(out).map((t) => t.ref.kind)).toEqual(['inbox', 'newChat']);
    expect(groupsOf(out.root)).toHaveLength(2);
  });
});
