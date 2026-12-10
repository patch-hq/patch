import { describe, expect, it } from 'vitest';
import { applyPlan, place, type Intent, type Plan } from '../model/place.js';
import { current } from '../model/tab.js';
import { findByRef, focusedGroup, focusedRef, visibleRefs } from '../model/select.js';
import { findGroup, groupsOf } from '../model/tree.js';
import type { Layout, Ref } from '../model/types.js';
import { chat, dirty, file, group, layout, split } from './layoutFixtures.js';

const terminal = (chatId: string): Ref => ({ kind: 'terminal', chatId });
const settings: Ref = { kind: 'settings' };

/** g1 [a*, b] | g2 [c*] — focused g1 */
const two = (focused = 'g1'): Layout =>
  layout(split('s', 'row', group('g1', [chat('a'), chat('b')]), group('g2', [chat('c')])), focused);
const one = (g = group('g1', [chat('a'), chat('b')])): Layout => layout(g, 'g1');

interface Row {
  intent: string;
  layout: Layout;
  ref: Ref;
  open: Intent;
  plan: Plan;
}

const rows: Row[] = [
  {
    intent: 'here: ref open in another group focuses it',
    layout: two(),
    ref: chat('c'),
    open: 'here',
    plan: { op: 'focus', groupId: 'g2', tabId: 'g2-t0' },
  },
  {
    intent: 'here: ref open in the focused group focuses it',
    layout: one(),
    ref: chat('b'),
    open: 'here',
    plan: { op: 'focus', groupId: 'g1', tabId: 'g1-t1' },
  },
  {
    intent: 'here: new ref navigates the active tab',
    layout: one(),
    ref: chat('n'),
    open: 'here',
    plan: { op: 'navigate', groupId: 'g1', tabId: 'g1-t0', ref: chat('n'), replace: false },
  },
  {
    intent: 'here: dirty active tab is kept, a new tab goes after it',
    layout: one(dirty(group('g1', [file('a', '/x'), chat('b')]), 0)),
    ref: chat('n'),
    open: 'here',
    plan: { op: 'insert', groupId: 'g1', index: 1, ref: chat('n') },
  },
  {
    intent: 'here: empty group takes a new tab',
    layout: one(group('g1', [])),
    ref: chat('n'),
    open: 'here',
    plan: { op: 'insert', groupId: 'g1', index: 0, ref: chat('n') },
  },
  {
    intent: 'tab: new tab right after the active one',
    layout: one(group('g1', [chat('a'), chat('b')], 0)),
    ref: chat('n'),
    open: 'tab',
    plan: { op: 'insert', groupId: 'g1', index: 1, ref: chat('n') },
  },
  {
    intent: 'tab: opens even when the ref exists elsewhere',
    layout: two(),
    ref: chat('c'),
    open: 'tab',
    plan: { op: 'insert', groupId: 'g1', index: 1, ref: chat('c') },
  },
  {
    intent: 'tab: empty group',
    layout: one(group('g1', [])),
    ref: chat('n'),
    open: 'tab',
    plan: { op: 'insert', groupId: 'g1', index: 0, ref: chat('n') },
  },
  {
    intent: 'side: no neighbour splits to the right',
    layout: one(),
    ref: chat('n'),
    open: 'side',
    plan: { op: 'split', groupId: 'g1', edge: 'right', ref: chat('n') },
  },
  {
    intent: 'side: last group of a row has no right neighbour',
    layout: two('g2'),
    ref: chat('n'),
    open: 'side',
    plan: { op: 'split', groupId: 'g2', edge: 'right', ref: chat('n') },
  },
  {
    intent: 'side: neighbour on the right is reused, navigating its active tab',
    layout: two(),
    ref: chat('n'),
    open: 'side',
    plan: { op: 'navigate', groupId: 'g2', tabId: 'g2-t0', ref: chat('n'), replace: false },
  },
  {
    intent: 'side: neighbour with a dirty active tab gets a new tab',
    layout: layout(
      split('s', 'row', group('g1', [chat('a')]), dirty(group('g2', [file('c', '/x')]), 0)),
      'g1',
    ),
    ref: chat('n'),
    open: 'side',
    plan: { op: 'insert', groupId: 'g2', index: 1, ref: chat('n') },
  },
  {
    intent: 'side: empty neighbour takes the tab',
    layout: layout(split('s', 'row', group('g1', [chat('a')]), group('g2', [])), 'g1'),
    ref: chat('n'),
    open: 'side',
    plan: { op: 'insert', groupId: 'g2', index: 0, ref: chat('n') },
  },
  {
    intent: 'side: ref already open is focused, not duplicated',
    layout: two(),
    ref: chat('b'),
    open: 'side',
    plan: { op: 'focus', groupId: 'g1', tabId: 'g1-t1' },
  },
  {
    intent: 'side: a column neighbour is not a right neighbour',
    layout: layout(split('s', 'column', group('g1', [chat('a')]), group('g2', [chat('c')])), 'g1'),
    ref: chat('n'),
    open: 'side',
    plan: { op: 'split', groupId: 'g1', edge: 'right', ref: chat('n') },
  },
  {
    intent: 'window: no layout change',
    layout: one(),
    ref: chat('n'),
    open: 'window',
    plan: { op: 'window', ref: chat('n') },
  },
  {
    intent: 'tool: open ref is focused',
    layout: layout(
      split('s', 'row', group('g1', [chat('a')]), group('g2', [chat('c'), file('c', '/x')])),
      'g1',
    ),
    ref: file('c', '/x'),
    open: 'tool',
    plan: { op: 'focus', groupId: 'g2', tabId: 'g2-t1' },
  },
  {
    intent: "tool: lands right after the owning chat's tab, in that chat's group",
    layout: two(),
    ref: file('c', '/x'),
    open: 'tool',
    plan: { op: 'insert', groupId: 'g2', index: 1, ref: file('c', '/x') },
  },
  {
    intent: 'tool: owning chat is not first in its group',
    layout: two(),
    ref: file('b', '/x'),
    open: 'tool',
    plan: { op: 'insert', groupId: 'g1', index: 2, ref: file('b', '/x') },
  },
  {
    intent: "tool: chat not open goes after the focused group's active tab",
    layout: two(),
    ref: file('zz', '/x'),
    open: 'tool',
    plan: { op: 'insert', groupId: 'g1', index: 1, ref: file('zz', '/x') },
  },
  {
    intent: 'drop-tab: at the marker index in that group',
    layout: two(),
    ref: chat('n'),
    open: { type: 'drop-tab', groupId: 'g2', index: 0 },
    plan: { op: 'insert', groupId: 'g2', index: 0, ref: chat('n') },
  },
  {
    intent: 'drop-edge: splits that group on that side',
    layout: two(),
    ref: chat('n'),
    open: { type: 'drop-edge', groupId: 'g2', edge: 'bottom' },
    plan: { op: 'split', groupId: 'g2', edge: 'bottom', ref: chat('n') },
  },
  {
    intent: 'promote: replaces the active tab entry',
    layout: one(),
    ref: chat('n'),
    open: { type: 'promote', tabId: 'g1-t0' },
    plan: { op: 'navigate', groupId: 'g1', tabId: 'g1-t0', ref: chat('n'), replace: true },
  },
];

describe('place: one row per intent', () => {
  it.each(rows)('$intent', ({ layout: l, ref, open, plan }) => {
    expect(place(l, ref, open)).toEqual(plan);
  });

  it('promote names its tab, wherever the focus is', () => {
    expect(place(two(), chat('n'), { type: 'promote', tabId: 'g2-t0' })).toEqual({
      op: 'navigate',
      groupId: 'g2',
      tabId: 'g2-t0',
      replace: true,
      ref: chat('n'),
    });
  });

  it('promote of a tab that is not in the layout is an error', () => {
    expect(() => place(one(), chat('n'), { type: 'promote', tabId: 'gone' })).toThrow(/gone/);
  });

  it('carries seq on the plan', () => {
    expect(place(one(), chat('n'), 'here', 9)).toMatchObject({ op: 'navigate', seq: 9 });
    expect(place(two(), chat('c'), 'here', 9)).toMatchObject({ op: 'focus', seq: 9 });
  });
});

describe('place: a singleton open anywhere is focused, except by an explicit window', () => {
  const l = layout(
    split('s', 'row', group('g1', [chat('a')]), group('g2', [settings, terminal('a')])),
    'g1',
  );
  const intents: Intent[] = [
    'here',
    'tab',
    'side',
    'tool',
    { type: 'promote', tabId: 'g1-t0' },
    { type: 'drop-tab', groupId: 'g1', index: 0 },
    { type: 'drop-edge', groupId: 'g1', edge: 'left' },
  ];

  it.each(intents)('%j', (intent) => {
    expect(place(l, { kind: 'settings', page: 'usage' }, intent)).toEqual({
      op: 'focus',
      groupId: 'g2',
      tabId: 'g2-t0',
    });
    expect(place(l, terminal('a'), intent)).toEqual({ op: 'focus', groupId: 'g2', tabId: 'g2-t1' });
  });

  it('an explicit window opens a window even for an open singleton', () => {
    expect(place(l, settings, 'window')).toEqual({ op: 'window', ref: settings });
  });

  it('a singleton not open follows its intent', () => {
    expect(place(one(), settings, 'tab')).toMatchObject({ op: 'insert' });
  });
});

describe('applyPlan', () => {
  it('focus activates the tab and focuses its group', () => {
    const out = applyPlan(two(), place(two(), chat('c'), 'here'));
    expect(out.focusedGroupId).toBe('g2');
    expect(focusedRef(out)).toEqual(chat('c'));
  });

  it('navigate pushes onto the tab history', () => {
    const out = applyPlan(one(), place(one(), chat('n'), 'here'));
    const tab = focusedGroup(out).tabs[0]!;
    expect(tab.entries).toEqual([chat('a'), chat('n')]);
    expect(current(tab)).toEqual(chat('n'));
    expect(focusedGroup(out).tabs).toHaveLength(2);
  });

  it('promote replaces the entry: same tab, no history', () => {
    const out = applyPlan(one(), place(one(), chat('n'), { type: 'promote', tabId: 'g1-t0' }));
    const tab = focusedGroup(out).tabs[0]!;
    expect(tab.id).toBe('g1-t0');
    expect(tab.entries).toEqual([chat('n')]);
  });

  it('insert adds an active tab at the index and focuses the group', () => {
    const out = applyPlan(
      two(),
      place(two(), chat('n'), { type: 'drop-tab', groupId: 'g2', index: 0 }),
    );
    const g2 = findGroup(out.root, 'g2')!;
    expect(g2.tabs.map((t) => current(t))).toEqual([chat('n'), chat('c')]);
    expect(out.focusedGroupId).toBe('g2');
    expect(g2.activeId).toBe(g2.tabs[0]!.id);
  });

  it('split adds a group holding the tab and focuses it', () => {
    const out = applyPlan(one(), place(one(), chat('n'), 'side'));
    const [left, right] = groupsOf(out.root);
    expect(left!.id).toBe('g1');
    expect(right!.tabs.map((t) => current(t))).toEqual([chat('n')]);
    expect(out.focusedGroupId).toBe(right!.id);
  });

  it('window changes nothing', () => {
    const l = one();
    expect(applyPlan(l, place(l, chat('n'), 'window'))).toBe(l);
  });

  it('seq lands on the tab showing the ref, and a later navigation clears it', () => {
    const opened = applyPlan(two(), place(two(), chat('c'), 'here', 7));
    expect(findGroup(opened.root, 'g2')!.tabs[0]!.pendingSeq).toBe(7);
    const moved = applyPlan(opened, place(opened, chat('n'), 'here'));
    expect(focusedGroup(moved).tabs[0]!.pendingSeq).toBeUndefined();
    const kept = applyPlan(opened, place(opened, chat('c'), 'here'));
    expect(findGroup(kept.root, 'g2')!.tabs[0]!.pendingSeq).toBe(7);
  });
});

describe('selectors', () => {
  it('visibleRefs lists each group’s active tab', () => {
    expect(visibleRefs(two())).toEqual([chat('a'), chat('c')]);
  });

  it('findByRef prefers the focused group when several tabs show the ref', () => {
    const l = layout(split('s', 'row', group('g1', [chat('a')]), group('g2', [chat('a')])), 'g2');
    expect(findByRef(l, chat('a'))!.group.id).toBe('g2');
    expect(findByRef({ ...l, focusedGroupId: 'g1' }, chat('a'))!.group.id).toBe('g1');
    expect(findByRef(l, chat('missing'))).toBeUndefined();
  });

  it('findByRef follows a tab that has navigated', () => {
    const l = applyPlan(one(), place(one(), chat('n'), 'here'));
    expect(findByRef(l, chat('n'))).toBeDefined();
    expect(findByRef(l, chat('a'))).toBeUndefined();
  });

  it('focusedGroup throws on a dangling focus', () => {
    expect(() => focusedGroup(layout(group('g1', []), 'gone'))).toThrow(/not in the layout/);
  });
});
