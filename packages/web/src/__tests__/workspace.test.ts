import { describe, expect, it } from 'vitest';
import { KINDS, type Kind, type Ref } from '../model/types.js';
import { closeGroup, closeOthers, closeTabs, closeWhere, moveTab } from '../model/close.js';
import { commit } from '../model/commit.js';
import { place } from '../model/place.js';
import { focusedSubject, focusedChatId, tabsOf, visibleChatIds } from '../model/select.js';
import { refKey } from '../model/tab.js';
import { groupsOf } from '../model/tree.js';
import { emptyLayout, homeOf, topRightGroup } from '../model/workspace.js';
import { chat, view, group, jobs, layout, split, ws } from './layoutFixtures.js';

const sample = (kind: Kind): Ref =>
  ({
    kind,
    chatId: 'c',
    path: '/p',
    jobId: 'j',
    head: 'h',
    padId: 'p',
    artifactId: 'a',
    section: 's',
  }) as unknown as Ref;

describe('homeOf', () => {
  it.each(Object.keys(KINDS) as Kind[])('%s has a home that is its own home', (kind) => {
    const home = homeOf(sample(kind));
    expect(refKey(homeOf(home))).toBe(refKey(home));
    expect(['self', 'chat', 'jobs', 'pads', 'artifacts']).toContain(KINDS[kind].home);
  });

  it('tools and files belong to their chat, job pages to Jobs, pad pages to Pads', () => {
    expect(homeOf(view('c', '/x'))).toEqual(chat('c'));
    expect(homeOf({ kind: 'jobRuns', jobId: 'j' })).toEqual({ kind: 'jobs' });
    expect(homeOf({ kind: 'newPad' })).toEqual({ kind: 'pads' });
    expect(homeOf({ kind: 'settings', page: 'x' })).toEqual({ kind: 'settings', page: 'x' });
  });
});

describe('topRightGroup', () => {
  it('is the last group of a row and the first of a column, recursively', () => {
    const root = split('r', 'row', group('a'), split('c', 'column', group('b'), group('d')));
    expect(topRightGroup(root).id).toBe('b');
  });
});

describe('subjects and selection', () => {
  it('the focused chat is the subject’s, whatever tab is showing', () => {
    const l = layout(group('g', 'w'), 'g', ws('w', [chat('a'), view('a', '/x')], 1));
    expect(focusedChatId(l)).toBe('a');
    expect(visibleChatIds(l)).toEqual(['a']);
  });

  it('a Jobs workspace selects no chat even with a chat’s tab inside', () => {
    const l = layout(group('g', 'w'), 'g', ws('w', [{ kind: 'jobs' }, chat('a')], 1));
    expect(focusedSubject(l)).toEqual({ kind: 'jobs' });
    expect(focusedChatId(l)).toBeNull();
  });

  it('a new layout is one new-chat draft', () => {
    const l = emptyLayout();
    expect(groupsOf(l.root)).toHaveLength(1);
    expect(focusedSubject(l)).toMatchObject({ kind: 'newChat' });
  });
});

describe('reachability', () => {
  it('clicking 1,000 chats keeps only what is shown or in Back', () => {
    let l = layout(group('g', 'w'), 'g', ws('w', [chat('0')]));
    for (let i = 1; i <= 1000; i++) l = commit(place(l, chat(String(i)), 'open'), true);
    expect(Object.keys(l.workspaces).length).toBeLessThanOrEqual(51);
  });

  it('a workspace the user built up stays parked after Back can no longer reach it', () => {
    let l = layout(group('g', 'w'), 'g', ws('w', [chat('keep')]));
    l = commit(place(l, view('keep', '/x'), 'add'), true);
    for (let i = 0; i < 80; i++) l = commit(place(l, chat(`n${i}`), 'open'), true);
    expect(Object.values(l.workspaces).some((w) => w.tabs.length === 2)).toBe(true);
  });

  it('a lone subject tab is dropped once nothing shows or remembers it', () => {
    let l = layout(group('g', 'w'), 'g', ws('w', [chat('a')]));
    for (let i = 0; i < 60; i++) l = commit(place(l, chat(`n${i}`), 'open'), true);
    expect(Object.values(l.workspaces).some((w) => refKey(w.subject) === refKey(chat('a')))).toBe(
      false,
    );
  });
});

describe('closing', () => {
  const two = () =>
    layout(
      split('s', 'row', group('g1', 'w1'), group('g2', 'w2')),
      'g1',
      ws('w1', [chat('a'), view('a', '/x'), view('a', '/y')]),
      ws('w2', [chat('c')]),
      ws('wp', [chat('p'), view('p', '/z')]),
    );

  it('closing a plain tab activates its neighbour', () => {
    const out = closeTabs(two(), ['w1-t1']);
    expect(out.workspaces['w1']!.tabs.map((t) => t.id)).toEqual(['w1-t0', 'w1-t2']);
  });

  it('closing the subject tab closes the group and discards the workspace', () => {
    const out = closeTabs(two(), ['w1-t0']);
    expect(groupsOf(out.root).map((g) => g.id)).toEqual(['g2']);
    expect(out.workspaces['w1']).toBeUndefined();
    expect(out.focusedGroupId).toBe('g2');
  });

  it('closing the last group leaves a new draft and keeps what is parked', () => {
    const out = closeGroup(closeGroup(two(), 'g2'), 'g1');
    expect(groupsOf(out.root)).toHaveLength(1);
    expect(focusedSubject(out)).toMatchObject({ kind: 'newChat' });
    expect(out.workspaces['wp']).toBeDefined();
  });

  it('closeOthers keeps the subject tab and the chosen one', () => {
    const out = closeOthers(two(), 'w1-t2');
    expect(out.workspaces['w1']!.tabs.map((t) => t.id)).toEqual(['w1-t0', 'w1-t2']);
  });

  it('closeWhere discards matching workspaces, parked ones included, and forgets their history', () => {
    const base = two();
    const l = {
      ...base,
      history: {
        entries: [
          ...base.history.entries,
          { groupId: 'g1', workspaceId: 'wp', tabId: 'wp-t0', ref: chat('p') },
        ],
        at: 1,
      },
    };
    const out = closeWhere(l, (r) => 'chatId' in r && r.chatId === 'p');
    expect(out.workspaces['wp']).toBeUndefined();
    expect(out.history.entries.every((e) => e.workspaceId !== 'wp')).toBe(true);
  });
});

describe('moving', () => {
  const two = () =>
    layout(
      split('s', 'row', group('g1', 'w1'), group('g2', 'w2')),
      'g1',
      ws('w1', [chat('a'), view('a', '/x'), view('a', '/y')]),
      ws('w2', [chat('c')]),
    );

  it('reorders within a workspace, never in front of the subject tab', () => {
    const out = moveTab(two(), 'w1-t2', { groupId: 'g1', index: 0 });
    expect(out.workspaces['w1']!.tabs.map((t) => t.id)).toEqual(['w1-t0', 'w1-t2', 'w1-t1']);
  });

  it('moves to another group’s workspace keeping the tab', () => {
    const out = moveTab(two(), 'w1-t1', { groupId: 'g2', index: 1 });
    expect(out.workspaces['w2']!.tabs.map((t) => t.id)).toEqual(['w2-t0', 'w1-t1']);
    expect(out.workspaces['w1']!.tabs).toHaveLength(2);
    expect(out.focusedGroupId).toBe('g2');
  });

  it('dropped on an edge, becomes a new group whose subject is the tab', () => {
    const out = moveTab(two(), 'w1-t1', { groupId: 'g1', edge: 'bottom' });
    expect(focusedSubject(out)).toEqual(view('a', '/x'));
    expect(tabsOf(out).filter((t) => t.id === 'w1-t1')).toHaveLength(1);
    expect(groupsOf(out.root)).toHaveLength(3);
  });

  it('dropped on an edge when its page has a parked workspace, opens a group on that workspace', () => {
    const l = layout(
      split('s', 'row', group('g1', 'w1'), group('g2', 'w2')),
      'g1',
      ws('w1', [chat('a'), jobs]),
      ws('w2', [chat('c')]),
      ws('wj', [jobs]),
    );
    const out = moveTab(l, 'w1-t1', { groupId: 'g1', edge: 'right' });
    expect(groupsOf(out.root).map((g) => g.workspaceId)).toEqual(['w1', 'wj', 'w2']);
    expect(focusedSubject(out)).toEqual(jobs);
    expect(out.workspaces['w1']!.tabs.map((t) => t.id)).toEqual(['w1-t0']);
  });

  it('dropped on an edge when its page is shown in another group, focuses that group', () => {
    const l = layout(
      split('s', 'row', group('g1', 'w1'), group('g2', 'w2')),
      'g1',
      ws('w1', [chat('a'), chat('c')]),
      ws('w2', [chat('c')]),
    );
    const out = moveTab(l, 'w1-t1', { groupId: 'g1', edge: 'right' });
    expect(groupsOf(out.root)).toHaveLength(2);
    expect(out.focusedGroupId).toBe('g2');
    expect(out.workspaces['w1']!.tabs.map((t) => t.id)).toEqual(['w1-t0']);
  });

  it('refuses to move a subject tab', () => {
    expect(() => moveTab(two(), 'w1-t0', { groupId: 'g2', index: 1 })).toThrow(/subject tab/);
  });
});
