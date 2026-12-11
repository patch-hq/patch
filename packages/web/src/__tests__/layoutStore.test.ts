import { beforeEach, describe, expect, it } from 'vitest';
import { TAB_KINDS } from '../layout/tabKinds.js';
import { current } from '../model/tab.js';
import { focusedGroup, focusedRef } from '../model/select.js';
import { findGroup, groupsOf } from '../model/tree.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { chat, file, group, layout, split } from './layoutFixtures.js';

const store = () => useLayoutStore.getState();
const refs = (id: string) => findGroup(store().root, id)!.tabs.map((t) => current(t));

/** g1 [a*, b] | g2 [c*] — focused g1 */
function two(): void {
  store().load(
    layout(split('s', 'row', group('g1', [chat('a'), chat('b')]), group('g2', [chat('c')])), 'g1'),
  );
}

beforeEach(() => {
  store()._reset();
  useUiStore.setState({ errors: [] } as never);
});

describe('navigate, back and forward', () => {
  it('pushes onto the tab and steps back and forward along it', () => {
    two();
    store().navigate('g1-t0', chat('x'));
    expect(focusedRef(store())).toEqual(chat('x'));
    store().back();
    expect(focusedRef(store())).toEqual(chat('a'));
    store().forward();
    expect(focusedRef(store())).toEqual(chat('x'));
  });

  it('replace swaps the current entry without growing history', () => {
    two();
    store().navigate('g1-t0', chat('x'), { replace: true });
    expect(focusedGroup(store()).tabs[0]!.entries).toEqual([chat('x')]);
  });

  it('a dirty tab refuses back and says why', () => {
    store().load(layout(group('g1', [file('c', 'one')]), 'g1'));
    store().navigate('g1-t0', file('c', 'two'));
    store().setDirty('g1-t0', true);
    store().back();
    expect(focusedRef(store())).toEqual(file('c', 'two'));
    expect(useUiStore.getState().errors.at(-1)?.detail).toMatch(/unsaved/);
  });
});

describe('closing', () => {
  it('closing a tab activates its neighbour', () => {
    two();
    store().closeTab('g1-t0');
    expect(focusedGroup(store()).activeId).toBe('g1-t1');
  });

  it("closing a group's last tab removes the group and focuses the one beside it", () => {
    two();
    store().focusGroup('g2');
    store().closeTab('g2-t0');
    expect(groupsOf(store().root).map((g) => g.id)).toEqual(['g1']);
    expect(store().focusedGroupId).toBe('g1');
  });

  it('the last group stays, empty', () => {
    store().load(layout(group('g1', [chat('a')]), 'g1'));
    store().closeTab('g1-t0');
    expect(focusedGroup(store()).tabs).toEqual([]);
  });

  it('closeGroup removes a group with its tabs', () => {
    two();
    store().closeGroup('g1');
    expect(store().focusedGroupId).toBe('g2');
    expect(groupsOf(store().root)).toHaveLength(1);
  });

  it('closeWhere closes matching tabs and prunes matching history', () => {
    two();
    store().navigate('g1-t1', chat('gone'));
    store().navigate('g1-t1', chat('kept'));
    store().closeWhere((r) => r.kind === 'chat' && (r.chatId === 'c' || r.chatId === 'gone'));
    expect(groupsOf(store().root).map((g) => g.id)).toEqual(['g1']);
    expect(focusedGroup(store()).tabs[1]!.entries).toEqual([chat('b'), chat('kept')]);
  });
});

describe('closing a tab with unsaved changes', () => {
  /** g1 [a*, edited-file (dirty)] | g2 [c*, other-file (dirty)] */
  function dirty(): void {
    store().load(
      layout(
        split(
          's',
          'row',
          group('g1', [chat('a'), file('c', 'edited.txt')]),
          group('g2', [chat('c'), file('c', 'other.txt')]),
        ),
        'g1',
      ),
    );
    store().setDirty('g1-t1', true);
    store().setDirty('g2-t1', true);
  }
  const answer = (ok: boolean) => {
    const dialogs: string[] = [];
    useUiStore.setState({
      confirm: (opts: { message: string }) => {
        dialogs.push(opts.message);
        return Promise.resolve(ok);
      },
    } as never);
    return dialogs;
  };
  const openTabs = () => groupsOf(store().root).flatMap((g) => g.tabs.map((t) => t.id));

  it('asks before closing it, naming the tab, and keeps it when declined', async () => {
    dirty();
    const dialogs = answer(false);
    await store().closeTab('g1-t1');
    expect(dialogs).toEqual(['Discard unsaved changes to edited.txt?']);
    expect(openTabs()).toContain('g1-t1');
  });

  it('closes it once the user agrees', async () => {
    dirty();
    answer(true);
    await store().closeTab('g1-t1');
    expect(openTabs()).not.toContain('g1-t1');
  });

  it('asks once for close-others, a closed group and closeWhere, closing nothing when declined', async () => {
    dirty();
    const dialogs = answer(false);
    await store().closeOthers('g1-t0');
    await store().closeGroup('g2');
    await store().closeWhere((r) => r.kind === 'file' && r.path === 'other.txt');
    expect(dialogs).toHaveLength(3);
    expect(openTabs()).toEqual(['g1-t0', 'g1-t1', 'g2-t0', 'g2-t1']);
  });

  it('does not ask when nothing is dirty, even for a whole group', async () => {
    two();
    const dialogs = answer(false);
    await store().closeGroup('g1');
    expect(dialogs).toEqual([]);
    expect(groupsOf(store().root)).toHaveLength(1);
  });
});

describe('tab kind icons', () => {
  it('give every kind an icon, and Chat, Triage, Inbox and Pads each their own', () => {
    const own = ['chat', 'triage', 'inbox', 'pads'] as const;
    expect(new Set(own.map((k) => TAB_KINDS[k].icon)).size).toBe(own.length);
  });
});

describe('moveTab', () => {
  it('reorders within a group by the gap index', () => {
    two();
    store().moveTab('g1-t0', { groupId: 'g1', index: 2 });
    expect(refs('g1')).toEqual([chat('b'), chat('a')]);
  });

  it('moves to another group at an index and focuses it', () => {
    two();
    store().moveTab('g1-t0', { groupId: 'g2', index: 0 });
    expect(refs('g2')).toEqual([chat('a'), chat('c')]);
    expect(store().focusedGroupId).toBe('g2');
  });

  it('moving a group’s only tab elsewhere removes that group', () => {
    two();
    store().moveTab('g2-t0', { groupId: 'g1', index: 1 });
    expect(groupsOf(store().root).map((g) => g.id)).toEqual(['g1']);
    expect(refs('g1')).toEqual([chat('a'), chat('c'), chat('b')]);
  });

  it('dropping on an edge splits that group around the tab', () => {
    two();
    store().moveTab('g1-t1', { groupId: 'g2', edge: 'bottom' });
    const groups = groupsOf(store().root);
    expect(groups).toHaveLength(3);
    expect(refs('g1')).toEqual([chat('a')]);
    expect(groups[2]!.tabs.map((t) => current(t))).toEqual([chat('b')]);
    expect(store().focusedGroupId).toBe(groups[2]!.id);
  });

  it('splitting a group around its own only tab is a no-op', () => {
    store().load(layout(group('g1', [chat('a')]), 'g1'));
    store().moveTab('g1-t0', { groupId: 'g1', edge: 'right' });
    expect(groupsOf(store().root)).toHaveLength(1);
  });

  it('a tab that is not in the layout is an error', () => {
    two();
    expect(() => store().moveTab('nope', { groupId: 'g1', index: 0 })).toThrow(/nope/);
  });
});

describe('focus, cycling and flags', () => {
  it('setActive focuses the group and activates the tab', () => {
    two();
    store().setActive('g2', 'g2-t0');
    expect(store().focusedGroupId).toBe('g2');
  });

  it('cycleTab wraps around the focused group', () => {
    two();
    store().cycleTab(1);
    expect(focusedGroup(store()).activeId).toBe('g1-t1');
    store().cycleTab(1);
    expect(focusedGroup(store()).activeId).toBe('g1-t0');
    store().cycleTab(-1);
    expect(focusedGroup(store()).activeId).toBe('g1-t1');
  });

  it('clearSeq drops the one-shot jump target', () => {
    two();
    store().place({ op: 'focus', groupId: 'g2', tabId: 'g2-t0', seq: 4 });
    expect(findGroup(store().root, 'g2')!.tabs[0]!.pendingSeq).toBe(4);
    store().clearSeq('g2-t0');
    expect(findGroup(store().root, 'g2')!.tabs[0]!.pendingSeq).toBeUndefined();
  });

  it('resize moves a divider', () => {
    two();
    store().resize('s', 0, 0.1);
    const root = store().root;
    expect(root.type === 'split' && root.children[0]!.size).toBeCloseTo(0.6);
  });

  it('an action on a tab that is gone changes nothing', () => {
    two();
    const before = store().root;
    store().setDirty('nope', true);
    expect(store().root).toBe(before);
  });
});
