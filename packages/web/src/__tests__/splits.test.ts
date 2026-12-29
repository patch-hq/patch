import { describe, expect, it } from 'vitest';
import { closeOthers, closeTabs, moveTab, moveToNewGroup } from '../model/close.js';
import { commit, go } from '../model/commit.js';
import { violation } from '../model/invariants.js';
import { place, type Intent } from '../model/place.js';
import { focusedChatId, focusedSubject, focusedTab, visibleRefs } from '../model/select.js';
import { rowUnits, shownPanes } from '../model/splits.js';
import { groupsOf, leavesOf } from '../model/tree.js';
import type { Edge, Layout, Ref } from '../model/types.js';
import { activate } from '../model/workspace.js';
import { decodeLayout, encodeLayout } from '../layout/persist.js';
import { chat, group, jobs, layout, single, split, view, ws } from './layoutFixtures.js';

const pads: Ref = { kind: 'pads' };
const settle = (l: Layout): Layout => {
  const out = commit(l, true);
  expect(violation(out)).toBeUndefined();
  return out;
};
const run = (l: Layout, ref: Ref, intent: Intent): Layout => settle(place(l, ref, intent));
const move = (l: Layout, tabId: string, at: string, edge: Edge): Layout =>
  settle(moveTab(l, tabId, { tabId: at, edge }));

/** One group on chat a with chat b, Jobs and Pads as tabs; a active. */
const one = (): Layout => single([chat('a'), chat('b'), jobs, pads]);
/** The same with b split to the right of a, b active. */
const joined = (): Layout => move(one(), 'w1-t1', 'w1-t0', 'right');
const row = (l: Layout) => rowUnits(l.workspaces['w1']!).map((u) => u.map((t) => t.ref));

describe('splitting', () => {
  it('shows a tab beside another in the same group, and joins them in the row', () => {
    const out = move(one(), 'w1-t2', 'w1-t0', 'right');
    expect(groupsOf(out.root)).toHaveLength(1);
    expect(visibleRefs(out)).toEqual([chat('a'), jobs]);
    expect(focusedTab(out).ref).toEqual(jobs);
    expect(row(out)).toEqual([[chat('a'), jobs], [chat('b')], [pads]]);
  });

  it.each([
    ['left', 'row', ['w1-t1', 'w1-t0']],
    ['right', 'row', ['w1-t0', 'w1-t1']],
    ['top', 'column', ['w1-t1', 'w1-t0']],
    ['bottom', 'column', ['w1-t0', 'w1-t1']],
  ] as const)('%s puts it on that side', (edge, dir, order) => {
    const panes = shownPanes(move(one(), 'w1-t1', 'w1-t0', edge).workspaces['w1']!);
    expect(panes).toMatchObject({ type: 'split', dir });
    expect(leavesOf(panes).map((p) => p.id)).toEqual(order);
  });

  it('the active tab dropped on its own pane leaves the next tab beside it', () => {
    const out = move(activate(one(), 'w1', 'w1-t1'), 'w1-t1', 'w1-t1', 'right');
    expect(visibleRefs(out)).toEqual([jobs, chat('b')]);
  });

  it('the only tab dropped on its own pane changes nothing on screen', () => {
    const out = run(single([chat('a')]), chat('a'), {
      type: 'split',
      tabId: 'w1-t0',
      edge: 'right',
    });
    expect(visibleRefs(out)).toEqual([chat('a')]);
  });

  it('a ref opens as a new pane, or as its own tab when the group has one', () => {
    const at: Intent = { type: 'split', tabId: 'w1-t0', edge: 'right' };
    const fresh = run(one(), chat('z'), at);
    expect(visibleRefs(fresh)).toEqual([chat('a'), chat('z')]);
    expect(fresh.workspaces['w1']!.tabs).toHaveLength(5);
    expect(run(one(), pads, at).workspaces['w1']!.tabs).toHaveLength(4);
  });

  it('a tab from another group joins the one it is dropped on', () => {
    const l = layout(
      split('s', 'row', group('g1', 'w1'), group('g2', 'w2')),
      'g1',
      ws('w1', [chat('a'), jobs]),
      ws('w2', [chat('c')]),
    );
    const out = move(l, 'w1-t1', 'w2-t0', 'bottom');
    expect(out.focusedGroupId).toBe('g2');
    expect(visibleRefs(out)).toEqual([chat('a'), chat('c'), jobs]);
  });

  it('two splits live in one row, one on screen at a time', () => {
    const out = move(activate(joined(), 'w1', 'w1-t2'), 'w1-t3', 'w1-t2', 'right');
    expect(visibleRefs(out)).toEqual([jobs, pads]);
    expect(visibleRefs(activate(out, 'w1', 'w1-t0'))).toEqual([chat('a'), chat('b')]);
  });
});

describe('a split and the rest of the row', () => {
  it('another tab shows on its own, and either joined tab brings the split back', () => {
    const away = activate(joined(), 'w1', 'w1-t2');
    expect(visibleRefs(away)).toEqual([jobs]);
    expect(visibleRefs(activate(away, 'w1', 'w1-t0'))).toEqual([chat('a'), chat('b')]);
  });

  it('a tab added from one side lands after the pair, never inside it', () => {
    const out = run(activate(joined(), 'w1', 'w1-t0'), chat('z'), 'add');
    expect(row(out)[0]).toEqual([chat('a'), chat('b')]);
    expect(row(out)[1]).toEqual([chat('z')]);
  });

  it('a joined tab dropped in the row stands alone again', () => {
    const out = settle(moveTab(joined(), 'w1-t1', { groupId: 'g1', index: 4 }));
    expect(visibleRefs(out)).toEqual([chat('b')]);
    expect(row(out)).toEqual([[chat('a')], [jobs], [pads], [chat('b')]]);
  });

  it('close others keeps the pair only if both stay', () => {
    expect(visibleRefs(settle(closeOthers(joined(), 'w1-t1')))).toEqual([chat('a'), chat('b')]);
    expect(row(settle(closeOthers(joined(), 'w1-t2')))).toEqual([[chat('a')], [jobs]]);
  });
});

describe('each side stands for itself', () => {
  it('the focused side is the selection, whatever the group’s subject', () => {
    expect(focusedChatId(joined())).toBe('b');
    expect(focusedChatId(activate(joined(), 'w1', 'w1-t0'))).toBe('a');
    const jobsSide = move(one(), 'w1-t2', 'w1-t0', 'right');
    expect(focusedSubject(jobsSide)).toEqual(jobs);
  });

  it('opening a chat that is one side focuses it there', () => {
    const l = activate(joined(), 'w1', 'w1-t0');
    for (const intent of ['open', 'group'] as const) {
      const out = run(l, chat('b'), intent);
      expect(groupsOf(out.root)).toHaveLength(1);
      expect(visibleRefs(out)).toEqual([chat('a'), chat('b')]);
      expect(focusedChatId(out)).toBe('b');
    }
  });

  it('opening the subject while a split without it is on screen brings the subject up', () => {
    const l = move(activate(one(), 'w1', 'w1-t2'), 'w1-t3', 'w1-t2', 'right');
    expect(visibleRefs(run(l, chat('a'), 'open'))).toEqual([chat('a')]);
  });

  it('Back returns to the side that was focused', () => {
    const l = settle(activate(joined(), 'w1', 'w1-t2'));
    const out = commit(go(l, -1), false);
    expect(visibleRefs(out)).toEqual([chat('a'), chat('b')]);
    expect(focusedChatId(out)).toBe('b');
  });
});

describe('closing one side', () => {
  it('leaves the other on its own', () => {
    const out = settle(closeTabs(joined(), ['w1-t1']));
    expect(visibleRefs(out)).toEqual([chat('a')]);
    expect(out.workspaces['w1']!.splits).toEqual([]);
  });

  it('the first tab too: the other side takes the group over, with the rest of the row', () => {
    const out = settle(closeTabs(joined(), ['w1-t0']));
    expect(groupsOf(out.root)).toHaveLength(1);
    expect(focusedSubject(out)).toEqual(chat('b'));
    expect(row(out)).toEqual([[chat('b')], [jobs], [pads]]);
  });

  it('a workspace the other side had parked joins it, so a chat still has one', () => {
    const l = joined();
    const parked = ws('wp', [chat('b'), view('b', '/x')]);
    const out = settle(closeTabs({ ...l, workspaces: { ...l.workspaces, wp: parked } }, ['w1-t0']));
    expect(out.workspaces['wp']).toBeUndefined();
    expect(row(out)).toEqual([[chat('b')], [jobs], [pads], [view('b', '/x')]]);
  });

  it('closes the group when another group already stands for the other side', () => {
    const l = layout(
      split('s', 'row', group('g1', 'w1'), group('g2', 'w2')),
      'g1',
      ws('w1', [chat('a'), chat('c')]),
      ws('w2', [chat('c')]),
    );
    const out = settle(closeTabs(move(l, 'w1-t1', 'w1-t0', 'right'), ['w1-t0']));
    expect(groupsOf(out.root).map((g) => g.id)).toEqual(['g2']);
  });

  it('three panes become two', () => {
    const three = move(joined(), 'w1-t2', 'w1-t1', 'bottom');
    expect(visibleRefs(three)).toHaveLength(3);
    expect(visibleRefs(settle(closeTabs(three, ['w1-t1'])))).toEqual([chat('a'), jobs]);
  });
});

describe('a group of its own', () => {
  it('takes one side out to a new group on the right', () => {
    const out = settle(moveToNewGroup(joined(), 'w1-t1'));
    expect(groupsOf(out.root)).toHaveLength(2);
    expect(visibleRefs(out)).toEqual([chat('a'), chat('b')]);
    expect(focusedSubject(out)).toEqual(chat('b'));
  });

  it('refuses the subject tab', () => {
    expect(() => moveToNewGroup(joined(), 'w1-t0')).toThrow(/subject tab/);
  });
});

describe('beside', () => {
  const inbox = (): Layout => single([{ kind: 'inbox' }, jobs]);

  it('splits the group, keeps focus on the list, and reuses the pane for the next one', () => {
    const first = run(inbox(), chat('x'), 'beside');
    expect(groupsOf(first.root)).toHaveLength(1);
    expect(visibleRefs(first)).toEqual([{ kind: 'inbox' }, chat('x')]);
    expect(focusedTab(first).ref).toEqual({ kind: 'inbox' });
    const second = run(first, chat('y'), 'beside');
    expect(visibleRefs(second)).toEqual([{ kind: 'inbox' }, chat('y')]);
    expect(second.workspaces['w1']!.tabs).toHaveLength(3);
    expect(second.history).toEqual(first.history);
  });

  it('leaves a chat already on screen where it is', () => {
    const l = run(inbox(), chat('x'), 'beside');
    expect(place(l, chat('x'), 'beside')).toBe(l);
  });
});

describe('saving', () => {
  it('a split survives a reload', () => {
    const l = joined();
    expect(decodeLayout(JSON.parse(encodeLayout(l)))).toEqual(l);
  });

  it('a layout saved before splits existed still loads', () => {
    const raw = JSON.parse(encodeLayout(one())) as { workspaces: Record<string, unknown>[] };
    for (const w of raw.workspaces) delete w['splits'];
    expect(decodeLayout(raw)).toEqual(one());
  });
});
