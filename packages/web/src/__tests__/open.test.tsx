import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { openPath, openRef, toggleRef } from '../lib/open.js';
import { useOpenable } from '../lib/useOpenable.js';
import { openRefInNewWindow } from '../lib/newWindow.js';
import { focusedRef } from '../model/select.js';
import { current } from '../model/tab.js';
import { groupsOf } from '../model/tree.js';
import type { Ref } from '../model/types.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { chat, group, layout } from './layoutFixtures.js';

vi.mock('../lib/newWindow.js', () => ({ openRefInNewWindow: vi.fn() }));

const store = () => useLayoutStore.getState();
const settings: Ref = { kind: 'settings' };

beforeEach(() => {
  vi.mocked(openRefInNewWindow).mockClear();
  store().load(layout(group('g1', [chat('a')]), 'g1'));
});

describe('openRef', () => {
  it('here navigates the active tab', () => {
    openRef(chat('b'));
    expect(focusedRef(store())).toEqual(chat('b'));
    expect(groupsOf(store().root)[0]!.tabs).toHaveLength(1);
  });

  it('tab adds a tab, side splits to the right', () => {
    openRef(chat('b'), 'tab');
    expect(groupsOf(store().root)[0]!.tabs).toHaveLength(2);
    openRef(chat('c'), 'side');
    expect(groupsOf(store().root)).toHaveLength(2);
    expect(focusedRef(store())).toEqual(chat('c'));
  });

  it('window opens a window with the seq and leaves the layout alone', () => {
    const before = store().root;
    openRef(chat('b'), 'window', 7);
    expect(openRefInNewWindow).toHaveBeenCalledWith(chat('b'), 7);
    expect(store().root).toBe(before);
  });

  it('an explicit window opens a window even for an open singleton', () => {
    openRef(settings, 'tab');
    openRef(settings, 'window');
    expect(openRefInNewWindow).toHaveBeenCalledWith(settings, undefined);
  });

  it('promote replaces the named tab without history', () => {
    openRef(chat('b'), { type: 'promote', tabId: 'g1-t0' });
    expect(groupsOf(store().root)[0]!.tabs[0]!.entries).toEqual([chat('b')]);
  });
});

describe('openPath', () => {
  it('opens what the URL names, with its seq', () => {
    openPath('/chats/z?seq=12');
    expect(focusedRef(store())).toEqual(chat('z'));
    expect(groupsOf(store().root)[0]!.tabs[0]!.pendingSeq).toBe(12);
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
    expect(groupsOf(store().root)[0]!.tabs.map((t) => current(t))).toEqual([chat('a'), terminal]);
    toggleRef(terminal);
    expect(focusedRef(store())).toEqual(chat('a'));
  });

  it('focuses an open tool that is not on screen instead of closing it', () => {
    const terminal: Ref = { kind: 'terminal', chatId: 'a' };
    toggleRef(terminal);
    store().setActive('g1', 'g1-t0');
    toggleRef(terminal);
    expect(focusedRef(store())).toEqual(terminal);
  });
});

function Link({ intent }: { intent?: 'side' }): JSX.Element {
  const o = useOpenable(chat('b'), intent);
  return (
    <>
      <a
        href="/chats/b"
        onClick={o.onClick}
        onAuxClick={o.onAuxClick}
        onContextMenu={o.onContextMenu}
      >
        link
      </a>
      {o.menu}
    </>
  );
}

describe('useOpenable', () => {
  it('click opens with the intent it was given', () => {
    render(<Link intent="side" />);
    fireEvent.click(screen.getByText('link'));
    expect(groupsOf(store().root)).toHaveLength(2);
  });

  it('⌘-click opens a window and middle-click a new tab', () => {
    render(<Link />);
    fireEvent.click(screen.getByText('link'), { metaKey: true });
    expect(openRefInNewWindow).toHaveBeenCalledWith(chat('b'), undefined);
    fireEvent(screen.getByText('link'), new MouseEvent('auxclick', { button: 1, bubbles: true }));
    expect(groupsOf(store().root)[0]!.tabs).toHaveLength(2);
  });

  it('right-click offers the four ways to open', () => {
    render(<Link />);
    fireEvent.contextMenu(screen.getByText('link'));
    const labels = screen.getAllByRole('menuitem').map((i) => i.textContent);
    expect(labels).toEqual(['Open', 'Open in new tab', 'Open to the side', 'Open in new window']);
    fireEvent.click(screen.getByText('Open to the side'));
    expect(groupsOf(store().root)).toHaveLength(2);
  });
});
