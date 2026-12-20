import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bootLayout, appPath, enterApp } from '../layout/boot.js';
import { LAYOUT_KEY, LAYOUT_KEY_V2, encodeLayout } from '../layout/persist.js';
import { focusedRef, focusedTab, focusedWorkspace } from '../model/select.js';
import { groupsOf } from '../model/tree.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { chat, group, layout, single, split, ws } from './layoutFixtures.js';

const store = () => useLayoutStore.getState();
let stop: () => void = () => {};

function at(path: string): void {
  history.replaceState(null, '', path);
}
const savedSubjects = (): unknown[] =>
  (JSON.parse(localStorage.getItem(LAYOUT_KEY)!).workspaces as { subject: unknown }[]).map(
    (w) => w.subject,
  );
const boot = (): void => {
  stop = bootLayout();
};

beforeEach(() => {
  localStorage.clear();
  useLayoutStore.setState(useLayoutStore.getInitialState(), true);
  useUiStore.setState({ errors: [] } as never);
  at('/app/');
});
afterEach(() => {
  stop();
  stop = () => {};
});

describe('appPath', () => {
  it('drops the router basename and keeps the query', () => {
    expect(appPath({ pathname: '/app/chats/x', search: '?seq=3' })).toBe('/chats/x?seq=3');
    expect(appPath({ pathname: '/app', search: '' })).toBe('/');
  });
});

describe('leaving a bare screen', () => {
  it('boots the layout at the page asked for, and the address follows it', () => {
    at('/app/welcome');
    boot();
    expect(localStorage.getItem(LAYOUT_KEY)).toBeNull();
    stop = enterApp('/chats/new');
    expect(focusedRef(store())).toMatchObject({ kind: 'newChat' });
    expect(location.pathname).toBe('/app/chats/new');
  });
});

describe('boot', () => {
  it('opens a deep link, with its seq, into the saved layout', () => {
    localStorage.setItem(LAYOUT_KEY, encodeLayout(single([chat('a')])));
    at('/app/chats/b?seq=5');
    boot();
    expect(focusedRef(store())).toEqual(chat('b'));
    expect(focusedTab(store()).pendingSeq).toBe(5);
  });

  it('a chat already shown in a group is only focused', () => {
    localStorage.setItem(
      LAYOUT_KEY,
      encodeLayout(
        layout(
          split('s', 'row', group('g1'), group('g2')),
          'g1',
          ws('g1', [chat('a')]),
          ws('g2', [chat('b')]),
        ),
      ),
    );
    at('/app/chats/b');
    boot();
    expect(groupsOf(store().root)).toHaveLength(2);
    expect(store().focusedGroupId).toBe('g2');
  });

  it('a chat that is not shown swaps in, and the saved workspace stays parked', () => {
    localStorage.setItem(LAYOUT_KEY, encodeLayout(single([chat('a'), chat('x')])));
    at('/app/chats/b');
    boot();
    expect(focusedRef(store())).toEqual(chat('b'));
    expect(
      Object.values(store().workspaces)
        .map((w) => w.tabs.length)
        .sort(),
    ).toEqual([1, 2]);
  });

  it('a corrupt layout is reported once, with its path, and boot starts empty', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem(LAYOUT_KEY, '{"v":4,"root":{"type":"group"}}');
    boot();
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('$.root'),
      expect.objectContaining({ path: '$.root.id' }),
    );
    expect(useUiStore.getState().errors).toHaveLength(1);
    expect(focusedRef(store())).toMatchObject({ kind: 'newChat' });
    error.mockRestore();
  });

  it('a v2 layout is migrated and saved as v4, v2 left in place', () => {
    const leaf = (id: string) => ({
      type: 'leaf',
      id: `p-${id}`,
      activeTabId: `t-${id}`,
      tabs: [{ id: `t-${id}`, descriptor: { kind: 'chat', chatId: id } }],
    });
    const v2 = JSON.stringify({
      focusedGroupId: 'g',
      groups: [{ id: 'g', size: 1, activePaneId: 'p-a', root: leaf('a') }],
    });
    localStorage.setItem(LAYOUT_KEY_V2, v2);
    boot();
    expect(focusedRef(store())).toEqual(chat('a'));
    expect(localStorage.getItem(LAYOUT_KEY)).not.toBeNull();
    expect(localStorage.getItem(LAYOUT_KEY_V2)).toBe(v2);
  });

  it('a path that opens nothing is reported, not shown as a silent empty page', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    at('/app/nonsense');
    boot();
    expect(useUiStore.getState().errors.at(-1)?.detail).toMatch(/Nothing opens at \/nonsense/);
    error.mockRestore();
  });

  it('a bare window draws no layout and touches nothing', () => {
    at('/app/menubar');
    boot();
    expect(localStorage.getItem(LAYOUT_KEY)).toBeNull();
    expect(location.pathname).toBe('/app/menubar');
  });
});

describe('persistence', () => {
  it('saves every change to the layout', () => {
    boot();
    store().place(chat('a'), 'open');
    expect(savedSubjects()).toContainEqual(chat('a'));
  });

  it('a tab window starts empty, opens its tab, and never saves', () => {
    localStorage.setItem(LAYOUT_KEY, encodeLayout(single([chat('a')])));
    at('/app/chats/b?tabWindow=1&sidebar=hidden');
    boot();
    expect(focusedWorkspace(store()).tabs).toHaveLength(1);
    expect(focusedRef(store())).toEqual(chat('b'));
    store().place(chat('c'), 'open');
    expect(savedSubjects()).toEqual([chat('a')]);
  });
});

describe('the address bar', () => {
  it('shows the focused tab, keeping the window-mode parameters', () => {
    at('/app/chats/b?tabWindow=1&sidebar=hidden&seq=3');
    boot();
    expect(location.pathname + location.search).toBe('/app/chats/b?tabWindow=1&sidebar=hidden');
    store().place(chat('c'), 'open');
    expect(location.pathname).toBe('/app/chats/c');
  });

  it('does not rewrite the URL for a change that leaves the focused ref alone', () => {
    boot();
    store().place(chat('a'), 'open');
    const spy = vi.spyOn(history, 'replaceState');
    store().resize('none', 0, 0);
    store().focusGroup(store().focusedGroupId);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('a fresh layout is a new chat and the address says so', () => {
    boot();
    expect(location.pathname).toBe('/app/chats/new');
  });
});
