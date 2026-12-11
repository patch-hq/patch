import { describe, expect, it } from 'vitest';
import { commit } from '../model/commit.js';
import { place, type Intent } from '../model/place.js';
import {
  focusedGroup,
  focusedRef,
  focusedSubject,
  focusedWorkspace,
  groupShowing,
} from '../model/select.js';
import { groupsOf } from '../model/tree.js';
import type { Layout, Ref } from '../model/types.js';
import { chat, file, group, jobs, layout, split, ws } from './layoutFixtures.js';

const run = (l: Layout, ref: Ref, intent: Intent, seq?: number): Layout =>
  commit(place(l, ref, intent, seq), true);
const shownBy = (l: Layout, groupId: string) =>
  l.workspaces[groupsOf(l.root).find((g) => g.id === groupId)!.workspaceId]!;

/** g1 shows chat a (+ file) | g2 shows chat c; a parked workspace for chat p. Focus g1. */
function two(): Layout {
  return layout(
    split('s', 'row', group('g1', 'wa'), group('g2', 'wc')),
    'g1',
    ws('wa', [chat('a'), file('a', '/x')]),
    ws('wc', [chat('c')]),
    ws('wp', [chat('p'), file('p', '/y')], 1),
  );
}

describe('open a subject', () => {
  it('focuses the group already showing it', () => {
    const out = run(two(), chat('c'), 'open');
    expect(out.focusedGroupId).toBe('g2');
    expect(groupsOf(out.root).map((g) => g.workspaceId)).toEqual(['wa', 'wc']);
  });

  it('swaps the focused group to it, parking what it showed', () => {
    const out = run(two(), chat('z'), 'open');
    expect(focusedSubject(out)).toEqual(chat('z'));
    expect(out.workspaces['wa']).toBeDefined();
  });

  it('brings back a parked workspace as it was left', () => {
    const out = run(two(), chat('p'), 'open');
    expect(focusedWorkspace(out).id).toBe('wp');
    expect(focusedRef(out)).toEqual(file('p', '/y'));
  });

  it('leaves the active tab alone when nothing changes', () => {
    const l = two();
    expect(run(l, chat('a'), 'open').workspaces['wa']).toBe(l.workspaces['wa']);
  });

  it('a jump lands on the subject tab and shows it', () => {
    const out = run(two(), chat('a'), 'open', 7);
    expect(focusedWorkspace(out)).toMatchObject({ activeId: 'wa-t0' });
    expect(focusedWorkspace(out).tabs[0]).toMatchObject({ pendingSeq: 7 });
  });
});

describe('beside', () => {
  it('swaps the group to the right, leaving focus and the left group alone', () => {
    const out = run(two(), chat('z'), 'beside');
    expect(out.focusedGroupId).toBe('g1');
    expect(shownBy(out, 'g2').subject).toEqual(chat('z'));
    expect(shownBy(out, 'g1').id).toBe('wa');
  });

  it('splits a group to the right when there is none, without taking focus', () => {
    const out = run(layout(group('g1', 'wa'), 'g1', ws('wa', [chat('a')])), chat('z'), 'beside');
    expect(groupsOf(out.root)).toHaveLength(2);
    expect(out.focusedGroupId).toBe('g1');
    expect(focusedSubject(out)).toEqual(chat('a'));
    expect(shownBy(out, groupsOf(out.root)[1]!.id).subject).toEqual(chat('z'));
  });

  it('does not move a chat that is already showing', () => {
    const l = two();
    expect(run(l, chat('a'), 'beside').root).toEqual(l.root);
  });

  it('is not a Back entry', () => {
    const l = run(two(), chat('p'), 'open');
    expect(run(l, chat('z'), 'beside').history).toEqual(l.history);
  });
});

describe('open something that is not a subject', () => {
  it('goes to its home and navigates the active tab', () => {
    const out = run(two(), file('c', '/z'), 'open');
    expect(out.focusedGroupId).toBe('g2');
    expect(focusedRef(out)).toEqual(file('c', '/z'));
    expect(focusedWorkspace(out).tabs).toHaveLength(1);
  });

  it('swaps to the home when it is not shown', () => {
    const out = run(two(), file('q', '/z'), 'open');
    expect(focusedSubject(out)).toEqual(chat('q'));
    expect(focusedRef(out)).toEqual(file('q', '/z'));
  });

  it('activates the tab already showing it', () => {
    const out = run(two(), file('a', '/x'), 'open');
    expect(focusedWorkspace(out).activeId).toBe('wa-t1');
  });

  it('adds after the active tab when that tab has unsaved changes', () => {
    const l = two();
    const dirty = {
      ...l.workspaces['wa']!,
      tabs: l.workspaces['wa']!.tabs.map((t) => (t.id === 'wa-t1' ? { ...t, dirty: true } : t)),
      activeId: 'wa-t1',
    };
    const out = run(
      { ...l, workspaces: { ...l.workspaces, wa: dirty } },
      file('a', '/other'),
      'open',
    );
    expect(focusedWorkspace(out).tabs.map((t) => t.ref)).toEqual([
      chat('a'),
      file('a', '/x'),
      file('a', '/other'),
    ]);
  });

  it('Jobs → a job navigates inside Jobs, and opening Jobs again returns', () => {
    const base = layout(group('g1', 'wj'), 'g1', ws('wj', [jobs]));
    const inside = run(base, { kind: 'job', jobId: 'j' }, 'open');
    expect(focusedSubject(inside)).toEqual(jobs);
    expect(focusedRef(inside)).toEqual({ kind: 'job', jobId: 'j' });
    expect(focusedRef(run(inside, jobs, 'open'))).toEqual(jobs);
  });
});

describe('add', () => {
  it('inserts after the active tab of the focused workspace and activates it', () => {
    const out = run(two(), file('a', '/n'), 'add');
    expect(focusedWorkspace(out).tabs.map((t) => t.ref)).toEqual([
      chat('a'),
      file('a', '/n'),
      file('a', '/x'),
    ]);
    expect(focusedRef(out)).toEqual(file('a', '/n'));
  });

  it('activates a tab already there instead of duplicating', () => {
    const out = run(two(), file('a', '/x'), 'add');
    expect(focusedWorkspace(out).tabs).toHaveLength(2);
    expect(focusedWorkspace(out).activeId).toBe('wa-t1');
  });

  it('lets another chat in as a plain tab', () => {
    const out = run(two(), chat('c'), 'add');
    expect(focusedSubject(out)).toEqual(chat('a'));
    expect(focusedWorkspace(out).tabs).toHaveLength(3);
  });
});

describe('group', () => {
  it('opens a new group right of the focused one whose subject is the ref', () => {
    const out = run(two(), file('a', '/x'), 'group');
    expect(groupsOf(out.root)).toHaveLength(3);
    expect(focusedSubject(out)).toEqual(file('a', '/x'));
    expect(groupsOf(out.root)[1]!.id).toBe(out.focusedGroupId);
  });

  it('focuses the group when the ref is already a shown subject', () => {
    const out = run(two(), chat('c'), 'group');
    expect(groupsOf(out.root)).toHaveLength(2);
    expect(out.focusedGroupId).toBe('g2');
  });

  it('shows a parked subject’s workspace', () => {
    const out = run(two(), chat('p'), 'group');
    expect(focusedWorkspace(out).id).toBe('wp');
  });

  it('a draft each time: two new groups are two workspaces', () => {
    const draft = (n: string): Ref => ({ kind: 'newChat', draft: n });
    const out = run(run(two(), draft('1'), 'group'), draft('2'), 'group');
    expect(groupsOf(out.root)).toHaveLength(4);
  });
});

describe('drops', () => {
  it('drop-tab inserts at the index of that group’s workspace', () => {
    const out = run(two(), file('c', '/n'), { type: 'drop-tab', groupId: 'g2', index: 1 });
    expect(shownBy(out, 'g2').tabs.map((t) => t.ref)).toEqual([chat('c'), file('c', '/n')]);
    expect(out.focusedGroupId).toBe('g2');
  });

  it('never drops in front of the subject tab', () => {
    const out = run(two(), file('a', '/n'), { type: 'drop-tab', groupId: 'g1', index: 0 });
    expect(shownBy(out, 'g1').tabs[0]!.ref).toEqual(chat('a'));
  });

  it('drop-edge splits at that edge', () => {
    const out = run(two(), chat('z'), { type: 'drop-edge', groupId: 'g2', edge: 'bottom' });
    const g = focusedGroup(out);
    expect(focusedSubject(out)).toEqual(chat('z'));
    expect(groupShowing(out, focusedWorkspace(out).id)).toBe(g);
    expect(groupsOf(out.root)).toHaveLength(3);
  });

  it('window changes nothing', () => {
    const l = two();
    expect(place(l, chat('z'), 'window')).toBe(l);
  });
});
