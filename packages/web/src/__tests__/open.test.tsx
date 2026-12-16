import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { openLink, openPath, openRef, toggleRef } from '../lib/open.js';
import { useOpenable } from '../lib/useOpenable.js';
import { focusedRef, focusedTab, focusedWorkspace } from '../model/select.js';
import { groupsOf } from '../model/tree.js';
import type { Ref } from '../model/types.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { chat, groupRefs, single } from './layoutFixtures.js';

// A window opens through the desktop bridge; no module is mocked, so the real URL is asserted.
const openWindow = vi.fn();

const store = () => useLayoutStore.getState();
const settings: Ref = { kind: 'settings' };

afterEach(() => {
  delete (window as unknown as { patch?: unknown }).patch;
});

beforeEach(() => {
  openWindow.mockClear();
  (window as unknown as { patch?: unknown }).patch = { openWindow };
  store().load(single([chat('a')]));
});

describe('openLink', () => {
  it('opens another chat in place', () => {
    openLink('/chats/b');
    expect(focusedRef(store())).toEqual(chat('b'));
    expect(groupsOf(store().root)).toHaveLength(1);
  });

  it('opens a page in place, as a click on the sidebar would', () => {
    openLink('/jobs');
    expect(focusedRef(store())).toEqual({ kind: 'jobs' });
    expect(groupRefs()).toEqual([[{ kind: 'jobs' }]]);
  });

  it('adds anything else to the group, so the page being read stays', () => {
    openLink('/chats/a/file?path=x.ts');
    expect(groupRefs()).toEqual([[chat('a'), { kind: 'file', chatId: 'a', path: 'x.ts' }]]);
    expect(groupsOf(store().root)).toHaveLength(1);
  });
});

describe('openRef', () => {
  it('open swaps the focused group to the chat and parks the one it showed', () => {
    openRef(chat('b'));
    expect(groupRefs()).toEqual([[chat('b')]]);
    expect(Object.keys(store().workspaces)).toHaveLength(2);
  });

  it('add adds a tab, group splits to the right', () => {
    openRef(chat('b'), 'add');
    expect(focusedWorkspace(store()).tabs).toHaveLength(2);
    openRef(chat('c'), 'group');
    expect(groupsOf(store().root)).toHaveLength(2);
    expect(focusedRef(store())).toEqual(chat('c'));
  });

  it('window opens a window with the seq and leaves the layout alone', () => {
    const before = store().root;
    openRef(chat('b'), 'window', 7);
    expect(openWindow).toHaveBeenCalledWith('/chats/b?tabWindow=1&sidebar=hidden&seq=7', undefined);
    expect(store().root).toBe(before);
  });

  it('an explicit window opens a window even for an open page', () => {
    openRef(settings, 'add');
    openRef(settings, 'window');
    expect(openWindow).toHaveBeenCalledWith('/settings?tabWindow=1&sidebar=hidden', undefined);
  });

  it('opening a settings ref on a shown Settings group switches its page', () => {
    openRef({ kind: 'settings' });
    openRef({ kind: 'settings', page: 'voice' });
    expect(focusedWorkspace(store()).tabs).toHaveLength(1);
    expect(focusedRef(store())).toEqual({ kind: 'settings', page: 'voice' });
  });
});

describe('openPath', () => {
  it('opens what the URL names, with its seq', () => {
    openPath('/chats/z?seq=12');
    expect(focusedRef(store())).toEqual(chat('z'));
    expect(focusedTab(store()).pendingSeq).toBe(12);
  });

  it('says so when nothing opens there', () => {
    expect(() => openPath('/nonsense')).toThrow(/Nothing opens at \/nonsense/);
  });

  it('rejects a seq that is not a number', () => {
    expect(() => openPath('/chats/z?seq=x')).toThrow(/Bad seq/);
  });
});

describe('toggleRef', () => {
  it('opens a tool, then closes it while it is the tab on screen', () => {
    const terminal: Ref = { kind: 'terminal', chatId: 'a' };
    toggleRef(terminal);
    expect(focusedRef(store())).toEqual(terminal);
    expect(groupRefs()).toEqual([[chat('a'), terminal]]);
    toggleRef(terminal);
    expect(focusedRef(store())).toEqual(chat('a'));
  });

  it('focuses an open tool that is not on screen instead of closing it', () => {
    const terminal: Ref = { kind: 'terminal', chatId: 'a' };
    toggleRef(terminal);
    store().setActive('g1', 'w1-t0');
    toggleRef(terminal);
    expect(focusedRef(store())).toEqual(terminal);
  });
});

function Link({ intent }: { intent?: 'group' }): ReactElement {
  const o = useOpenable(chat('b'), intent);
  return (
    <>
      <a
        href="/chats/b"
        onClick={o.onClick}
        onAuxClick={o.onAuxClick}
        onContextMenu={o.onContextMenu}
        draggable={o.draggable}
        onDragStart={o.onDragStart}
      >
        link
      </a>
      {o.menu}
    </>
  );
}

describe('useOpenable', () => {
  it('click opens with the intent it was given', () => {
    render(<Link intent="group" />);
    fireEvent.click(screen.getByText('link'));
    expect(groupsOf(store().root)).toHaveLength(2);
  });

  it('⌘-click opens a window and middle-click adds a tab', () => {
    render(<Link />);
    fireEvent.click(screen.getByText('link'), { metaKey: true });
    expect(openWindow).toHaveBeenCalledWith('/chats/b?tabWindow=1&sidebar=hidden', undefined);
    fireEvent(screen.getByText('link'), new MouseEvent('auxclick', { button: 1, bubbles: true }));
    expect(focusedWorkspace(store()).tabs).toHaveLength(2);
  });

  it('dragging it carries the ref to drop on a tab row or a group edge', () => {
    render(<Link />);
    const link = screen.getByText('link');
    expect(link.getAttribute('draggable')).toBe('true');
    const dataTransfer = { setData: vi.fn(), effectAllowed: '' };
    fireEvent.dragStart(link, { dataTransfer });
    expect(dataTransfer.setData).toHaveBeenCalledWith(
      'application/x-patch-tab',
      JSON.stringify({ ref: chat('b') }),
    );
  });

  it('right-click offers the four ways to open', () => {
    render(<Link />);
    fireEvent.contextMenu(screen.getByText('link'));
    const labels = screen.getAllByRole('menuitem').map((i) => i.textContent);
    expect(labels).toEqual([
      'Open',
      'Add to this group',
      'Open in new group',
      'Open in new window',
    ]);
    fireEvent.click(screen.getByText('Open in new group'));
    expect(groupsOf(store().root)).toHaveLength(2);
  });
});
