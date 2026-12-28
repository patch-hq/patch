import { beforeEach, describe, expect, it } from 'vitest';
import type { Ref } from '../model/types.js';
import { focusedRef, focusedSubject, focusedWorkspace, tabsOf } from '../model/select.js';
import { groupsOf } from '../model/tree.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { chat, view, group, layout, split, ws } from './layoutFixtures.js';

const store = () => useLayoutStore.getState();
const subjects = () =>
  groupsOf(store().root).map((g) => store().workspaces[g.workspaceId]!.subject);

/** g1 shows chat a (+ two files), g2 shows chat c. Focus g1. */
function two(second: Ref = view('a', '/x')): void {
  store().load(
    layout(
      split('s', 'row', group('g1', 'wa'), group('g2', 'wc')),
      'g1',
      ws('wa', [chat('a'), second, view('a', '/y')]),
      ws('wc', [chat('c')]),
    ),
  );
}

beforeEach(() => {
  useLayoutStore.setState(useLayoutStore.getInitialState(), true);
  useUiStore.setState({ errors: [] } as never);
});

describe('history across the app', () => {
  it('Back and Forward step one list: a swap, a group switch, then in-page navigation', () => {
    two();
    store().place(chat('z'), 'open');
    store().focusGroup('g2');
    store().navigate('wc-t0', view('c', '/n'));
    expect(focusedRef(store())).toEqual(view('c', '/n'));
    store().go(-1);
    expect(focusedRef(store())).toEqual(chat('c'));
    store().go(-1);
    expect(store().focusedGroupId).toBe('g1');
    expect(focusedSubject(store())).toEqual(chat('z'));
    store().go(-1);
    expect(focusedSubject(store())).toEqual(chat('a'));
    store().go(1);
    expect(focusedSubject(store())).toEqual(chat('z'));
  });

  it('Back swaps the group back to the parked workspace with its tabs', () => {
    two();
    store().setActive('g1', 'wa-t2');
    store().place(chat('z'), 'open');
    store().go(-1);
    expect(focusedWorkspace(store()).id).toBe('wa');
    expect(focusedRef(store())).toEqual(view('a', '/y'));
    expect(subjects()).toEqual([chat('a'), chat('c')]);
  });

  it('a new action after Back drops the forward part', () => {
    two();
    store().place(chat('z'), 'open');
    store().go(-1);
    store().place(chat('y'), 'open');
    store().go(1);
    expect(focusedSubject(store())).toEqual(chat('y'));
  });

  it('does nothing past either end', () => {
    two();
    store().go(-1);
    store().go(1);
    expect(focusedSubject(store())).toEqual(chat('a'));
  });

  it('a dirty tab refuses a step that would change it, and says why', () => {
    store().load(
      layout(group('g1', 'w'), 'g1', ws('w', [chat('c'), { kind: 'job', jobId: 'one' }], 1)),
    );
    store().navigate('w-t1', { kind: 'job', jobId: 'two' });
    store().setDirty('w-t1', true);
    store().go(-1);
    expect(focusedRef(store())).toEqual({ kind: 'job', jobId: 'two' });
    expect(useUiStore.getState().errors.at(-1)?.detail).toMatch(/unsaved/);
  });

  it('a tab closed behind a history entry is forgotten, so Back skips it', async () => {
    two();
    store().place(view('a', '/n'), 'add');
    await store().closeTab('wa-t0');
    store().go(-1);
    expect(store().history.entries.every((e) => store().workspaces[e.workspaceId])).toBe(true);
  });
});

describe('new group', () => {
  it('adds a box each time, each its own new-chat draft', () => {
    store().newGroup();
    store().newGroup();
    expect(groupsOf(store().root)).toHaveLength(3);
    expect(new Set(subjects().map((s) => JSON.stringify(s))).size).toBe(3);
  });

  it('keeps an empty draft only while it is shown', () => {
    store().newGroup();
    store().place(chat('a'), 'open');
    expect(Object.keys(store().workspaces)).toHaveLength(3);
    store().place(chat('b'), 'open');
    expect(
      Object.values(store().workspaces).filter((w) => w.subject.kind === 'newChat').length,
    ).toBeLessThanOrEqual(2);
  });
});

describe('promote', () => {
  it('turns the draft into its chat in place: same tab, same subject slot, no new entry', () => {
    store().load(layout(group('g', 'w'), 'g', ws('w', [{ kind: 'newChat', draft: 'd' }])));
    const entries = store().history.entries.length;
    store().promote('w-t0', chat('real'));
    expect(focusedSubject(store())).toEqual(chat('real'));
    expect(focusedWorkspace(store()).tabs[0]!.id).toBe('w-t0');
    expect(store().history.entries).toHaveLength(entries);
    store().place(chat('real'), 'open');
    expect(Object.keys(store().workspaces)).toEqual(['w']);
  });

  it('does nothing when the tab is gone', () => {
    two();
    const before = store().workspaces;
    store().promote('nope', chat('x'));
    expect(store().workspaces).toBe(before);
  });
});

describe('closing', () => {
  it('closing the subject tab closes the group', async () => {
    two();
    await store().closeTab('wa-t0');
    expect(subjects()).toEqual([chat('c')]);
    expect(store().focusedGroupId).toBe('g2');
  });

  it('the last group becomes a new draft', async () => {
    store().load(layout(group('g', 'w'), 'g', ws('w', [chat('a')])));
    await store().closeTab('w-t0');
    expect(focusedSubject(store())).toMatchObject({ kind: 'newChat' });
  });

  it('closeWhere closes matching workspaces wherever they are', async () => {
    two();
    store().place(chat('z'), 'open');
    await store().closeWhere((r) => 'chatId' in r && r.chatId === 'a');
    expect(tabsOf(store()).some((t) => 'chatId' in t.ref && t.ref.chatId === 'a')).toBe(false);
  });
});

describe('a rename or delete of files', () => {
  const file = (hostId: string, path: string): Ref => ({ kind: 'file', hostId, path });
  const shown = () => tabsOf(store()).map((t) => t.ref);

  it('moves the tabs on it, closes one it replaces, and leaves another host alone', async () => {
    store().load(
      layout(
        group('g', 'w'),
        'g',
        ws('w', [chat('a'), file('h1', '/d/x'), file('h1', '/e/x'), file('h2', '/d/x')]),
      ),
    );
    await store().moveFiles('h1', '/d', '/e');
    expect(shown()).toEqual([chat('a'), file('h1', '/e/x'), file('h2', '/d/x')]);
  });
});

describe('unsaved changes', () => {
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
  const dirty = () => {
    two({ kind: 'job', jobId: 'j1' });
    store().setDirty('wa-t1', true);
  };
  const open = () => tabsOf(store()).map((t) => t.id);

  it('asks before closing the tab, naming it, and keeps it when declined', async () => {
    dirty();
    const dialogs = answer(false);
    await store().closeTab('wa-t1');
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0]).toMatch(/^Discard unsaved changes to .+\?$/);
    expect(open()).toContain('wa-t1');
  });

  it('closes it once the user agrees', async () => {
    dirty();
    answer(true);
    await store().closeTab('wa-t1');
    expect(open()).not.toContain('wa-t1');
  });

  it('closing the subject tab asks about every tab of the workspace it takes with it', async () => {
    dirty();
    const dialogs = answer(false);
    await store().closeTab('wa-t0');
    expect(dialogs).toHaveLength(1);
    expect(open()).toContain('wa-t0');
  });

  it('does not ask when nothing is dirty', async () => {
    two();
    const dialogs = answer(false);
    await store().closeGroup('g1');
    expect(dialogs).toEqual([]);
  });

  it('only a file-like tab can be dirty', () => {
    two();
    expect(() => store().setDirty('wc-t0', true)).toThrow(/cannot be dirty/);
  });
});

describe('tabs', () => {
  it('cycles within the focused workspace', () => {
    two();
    store().cycleTab(1);
    expect(focusedWorkspace(store()).activeId).toBe('wa-t1');
    store().cycleTab(-2);
    expect(focusedWorkspace(store()).activeId).toBe('wa-t2');
  });

  it('selects a tab by position, counting from the end when negative', () => {
    two();
    store().selectTab(1);
    expect(focusedWorkspace(store()).activeId).toBe('wa-t1');
    store().selectTab(-1);
    expect(focusedWorkspace(store()).activeId).toBe('wa-t2');
    store().selectTab(7);
    expect(focusedWorkspace(store()).activeId).toBe('wa-t2');
  });

  it('clearSeq removes a jump target', () => {
    two();
    store().place(chat('a'), 'open', 9);
    store().clearSeq('wa-t0');
    expect(focusedWorkspace(store()).tabs[0]!.pendingSeq).toBeUndefined();
  });
});
