// Everything openable offers ⌘/Ctrl-click (new window), middle-click (new tab)
// and a right-click menu of the four ways to open — spec/14 § Opening things.

import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { OpenableLink, OpenableButton } from '../components/OpenableLink.js';
import { focusedRef, focusedWorkspace } from '../model/select.js';
import { groupsOf } from '../model/tree.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { chat, single } from './layoutFixtures.js';

const store = () => useLayoutStore.getState();

let open: MockInstance<typeof window.open>;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
beforeEach(() => {
  open = vi.spyOn(window, 'open').mockReturnValue(null);
  store().load(single([chat('a')]));
});

function rightClick(el: HTMLElement): boolean {
  const ev = new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    clientX: 50,
    clientY: 60,
  });
  fireEvent(el, ev);
  return ev.defaultPrevented;
}

describe('OpenableLink', () => {
  it('is an anchor to the ref’s own path', () => {
    render(
      <OpenableLink opens={{ kind: 'job', jobId: 'j1' }} data-testid="l">
        job
      </OpenableLink>,
    );
    expect(screen.getByTestId('l')).toHaveAttribute('href', '/app/jobs/j1');
  });

  it('carries a chat’s jump target in its address', () => {
    render(
      <OpenableLink opens={{ kind: 'chat', chatId: 'c1' }} seq={5} data-testid="l">
        chat
      </OpenableLink>,
    );
    expect(screen.getByTestId('l')).toHaveAttribute('href', '/app/chats/c1?seq=5');
  });

  it('cmd-click opens a window and does not change the layout', () => {
    render(
      <OpenableLink opens={{ kind: 'job', jobId: 'j1' }} data-testid="l">
        job
      </OpenableLink>,
    );
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
    fireEvent(screen.getByTestId('l'), ev);
    expect(open.mock.calls[0]![0]).toBe('/app/jobs/j1?tabWindow=1&sidebar=hidden');
    expect(ev.defaultPrevented).toBe(true);
    expect(focusedRef(store())).toEqual(chat('a'));
  });

  it('a plain click opens with the intent it was given', () => {
    render(
      <OpenableLink opens={chat('c1')} intent="group" data-testid="l">
        c
      </OpenableLink>,
    );
    fireEvent.click(screen.getByTestId('l'));
    expect(groupsOf(store().root)).toHaveLength(2);
    expect(focusedRef(store())).toEqual(chat('c1'));
  });

  it('a plain click defaults to open: the group swaps to the chat', () => {
    render(
      <OpenableLink opens={chat('c1')} data-testid="l">
        c
      </OpenableLink>,
    );
    fireEvent.click(screen.getByTestId('l'));
    expect(groupsOf(store().root)).toHaveLength(1);
    expect(focusedRef(store())).toEqual(chat('c1'));
  });

  it('carries a chat’s jump target into the window it opens', () => {
    render(
      <OpenableLink opens={chat('c1')} seq={12} data-testid="l">
        c
      </OpenableLink>,
    );
    fireEvent.click(screen.getByTestId('l'), { metaKey: true });
    expect(open.mock.calls[0]![0]).toBe('/app/chats/c1?tabWindow=1&sidebar=hidden&seq=12');
  });

  it('middle-click adds a tab', () => {
    render(
      <OpenableLink opens={{ kind: 'jobs' }} data-testid="l">
        jobs
      </OpenableLink>,
    );
    fireEvent(
      screen.getByTestId('l'),
      new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }),
    );
    expect(focusedWorkspace(store()).tabs).toHaveLength(2);
    expect(focusedRef(store())).toEqual({ kind: 'jobs' });
  });

  it('right-click offers all four ways; the window item opens a window', () => {
    render(
      <OpenableLink opens={{ kind: 'settings' }} data-testid="l">
        s
      </OpenableLink>,
    );
    expect(rightClick(screen.getByTestId('l'))).toBe(true);
    for (const id of ['open', 'add', 'group', 'window'])
      expect(screen.getByTestId(`open-menu-${id}`)).toBeTruthy();
    fireEvent.click(screen.getByTestId('open-menu-window'));
    expect(open.mock.calls[0]![0]).toBe('/app/settings?tabWindow=1&sidebar=hidden');
  });
});

describe('OpenableButton', () => {
  it('click opens the ref; cmd-click opens a window instead', () => {
    render(
      <OpenableButton opens={chat('c9')} intent="add" data-testid="b">
        b
      </OpenableButton>,
    );
    fireEvent.click(screen.getByTestId('b'));
    expect(focusedWorkspace(store()).tabs).toHaveLength(2);
    fireEvent.click(screen.getByTestId('b'), { metaKey: true });
    expect(open.mock.calls[0]![0]).toBe('/app/chats/c9?tabWindow=1&sidebar=hidden');
    expect(focusedWorkspace(store()).tabs).toHaveLength(2);
  });
});
