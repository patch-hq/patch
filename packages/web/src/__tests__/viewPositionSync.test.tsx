// Handover (spec/05 § Handover): ref <-> position mapping, and the sync
// component's rules — adopt on launch / foreground, report only after use.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { positionFromRef, refFromPosition } from '../lib/viewPosition.js';
import { parseUrl } from '../layout/tabKinds.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { chat, group, layout, shownPath } from './layoutFixtures.js';
import { ViewPositionSync, VIEW_POSITION_DEBOUNCE_MS } from '../components/ViewPositionSync.js';
import { useViewPositionStore } from '../stores/viewPositionStore.js';
import { usePreferencesStore, DEFAULT_PREFERENCES } from '../stores/preferencesStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import type { PatchWs } from '../api/ws.js';

/** Reports the chat as scrolled to `seq`'s top, or pinned to the end when null. */
const scrollTo = (chatId: string, seq: number | null): void =>
  useViewPositionStore.getState().setScroll(chatId, {
    offset: 0,
    atBottom: seq === null,
    anchor: seq === null ? null : { seq, delta: 0 },
  });

describe('position <-> ref', () => {
  it('maps pages both ways', () => {
    expect(positionFromRef(chat('c1'), 12)).toEqual({ page: 'chat', id: 'c1', seq: 12 });
    expect(positionFromRef(chat('c1'), null)).toEqual({ page: 'chat', id: 'c1' });
    expect(positionFromRef({ kind: 'newChat' }, null)).toBeNull();
    expect(positionFromRef({ kind: 'jobs' }, null)).toEqual({ page: 'jobs' });
    expect(positionFromRef({ kind: 'job', jobId: 'j1' }, null)).toEqual({ page: 'job', id: 'j1' });
    expect(positionFromRef({ kind: 'pad', padId: 'p1' }, null)).toEqual({ page: 'pad', id: 'p1' });
    expect(positionFromRef({ kind: 'settings', page: 'hosts' }, null)).toEqual({
      page: 'settings',
    });
    expect(positionFromRef({ kind: 'lifecycle', section: 'x' }, null)).toBeNull();
    expect(refFromPosition({ page: 'chat', id: 'c1', seq: 12 })).toEqual(chat('c1'));
    expect(refFromPosition({ page: 'job', id: 'j1' })).toEqual({ kind: 'job', jobId: 'j1' });
    expect(refFromPosition({ page: 'settings' })).toEqual({ kind: 'settings' });
  });
});

/** Mount with the layout showing what `path` names (nothing for `/`). */
function mount(path: string): { send: ReturnType<typeof vi.fn> } {
  const ref = parseUrl(path);
  useLayoutStore.getState().load(layout(group('g1', ref ? [ref] : []), 'g1'));
  const send = vi.fn();
  render(
    <MemoryRouter initialEntries={[path]}>
      <ViewPositionSync ws={{ send } as unknown as PatchWs} />
    </MemoryRouter>,
  );
  return { send };
}

const remote = (over: Record<string, unknown> = {}) => ({
  page: 'chat' as const,
  id: 'c9',
  seq: 5,
  surfaceId: 'phone',
  updatedAt: 100,
  ...over,
});

describe('ViewPositionSync', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useViewPositionStore.setState({ remote: null, handledAt: 0, scroll: null, received: false });
    usePresenceStore.setState({ surfaceId: 'desk' });
    usePreferencesStore.setState({ preferences: DEFAULT_PREFERENCES, loaded: true });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('adopts the other surface position when the launch snapshot arrives', () => {
    mount('/jobs');
    act(() => useViewPositionStore.getState().applyUpdated(remote(), 'desk'));
    expect(shownPath()).toBe('/chats/c9?seq=5');
  });

  it.each(['/jobs?tabWindow=1&capture=1', '/jobs?tabWindow=1'])(
    'keeps the requested screen isolated in %s',
    (path) => {
      const { send } = mount(path);
      act(() => useViewPositionStore.getState().applyUpdated(remote(), 'desk'));
      expect(shownPath()).toBe('/jobs');
      fireEvent.pointerDown(window);
      act(() => window.dispatchEvent(new Event('focus')));
      act(() => vi.advanceTimersByTime(VIEW_POSITION_DEBOUNCE_MS + 1));
      expect(shownPath()).toBe('/jobs');
      expect(send).not.toHaveBeenCalled();
      expect(useViewPositionStore.getState().handledAt).toBe(0);
    },
  );

  it('restores its own last position when the launch snapshot is its own (a restart)', () => {
    mount('/');
    act(() => useViewPositionStore.getState().applyUpdated(remote({ surfaceId: 'desk' }), 'desk'));
    expect(shownPath()).toBe('/chats/c9?seq=5');
  });

  it("ignores its own surface's echo once the launch snapshot has arrived", () => {
    mount('/jobs');
    act(() => useViewPositionStore.getState().applyUpdated(remote({ updatedAt: 50 }), 'desk'));
    expect(shownPath()).toBe('/chats/c9?seq=5');
    act(() =>
      useViewPositionStore
        .getState()
        .applyUpdated(remote({ surfaceId: 'desk', id: 'c2', updatedAt: 200 }), 'desk'),
    );
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(shownPath()).toBe('/chats/c9?seq=5');
  });

  it('drops a position that arrives while the window is in use: the screen never moves under a hand', () => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    mount('/jobs');
    fireEvent.pointerDown(window);
    act(() => useViewPositionStore.getState().applyUpdated(remote(), 'desk'));
    expect(shownPath()).toBe('/jobs');
    // Coming back to it later does not move it either: that move is gone.
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(shownPath()).toBe('/jobs');
    expect(useViewPositionStore.getState().handledAt).toBe(100);
    focus.mockRestore();
  });

  it('goes there at once when the position arrives while the window is not focused', () => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    mount('/jobs');
    fireEvent.pointerDown(window);
    act(() => useViewPositionStore.getState().applyUpdated(remote(), 'desk'));
    expect(shownPath()).toBe('/chats/c9?seq=5');
    focus.mockRestore();
  });

  it('never sends the same place twice', () => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const { send } = mount('/chats/c1');
    fireEvent.pointerDown(window);
    act(() => scrollTo('c1', null));
    act(() => {
      vi.advanceTimersByTime(VIEW_POSITION_DEBOUNCE_MS + 1);
    });
    // A streaming reply re-anchors at the latest over and over: not a move.
    for (let i = 0; i < 5; i++) {
      act(() => scrollTo('c1', null));
      act(() => {
        vi.advanceTimersByTime(5000);
      });
    }
    expect(send).toHaveBeenCalledTimes(1);
    focus.mockRestore();
  });

  it('sends the final position as the user leaves the window, without waiting for the debounce', () => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const { send } = mount('/chats/c1');
    fireEvent.pointerDown(window);
    act(() => {
      vi.advanceTimersByTime(VIEW_POSITION_DEBOUNCE_MS + 1);
    });
    act(() => scrollTo('c1', 40));
    act(() => {
      window.dispatchEvent(new Event('blur'));
    });
    expect(send).toHaveBeenLastCalledWith({
      type: 'view_position.set',
      page: 'chat',
      id: 'c1',
      seq: 40,
    });
    focus.mockRestore();
  });

  it('adopts a position only once', () => {
    mount('/jobs');
    act(() => useViewPositionStore.getState().applyUpdated(remote(), 'desk'));
    act(() => {
      window.history.pushState({}, '', '/');
    });
    expect(useViewPositionStore.getState().handledAt).toBe(100);
  });

  it('reports nothing until the user has used the surface, then reports the page', () => {
    const { send } = mount('/chats/c1');
    act(() => {
      vi.advanceTimersByTime(VIEW_POSITION_DEBOUNCE_MS + 1);
    });
    expect(send).not.toHaveBeenCalled();

    fireEvent.pointerDown(window);
    act(() => scrollTo('c1', 33));
    act(() => {
      vi.advanceTimersByTime(VIEW_POSITION_DEBOUNCE_MS + 1);
    });
    expect(send).toHaveBeenCalledWith({
      type: 'view_position.set',
      page: 'chat',
      id: 'c1',
      seq: 33,
    });
  });

  it('reports the open chat on first touch even when nothing else changes', () => {
    const { send } = mount('/chats/c1');
    act(() => {
      vi.advanceTimersByTime(VIEW_POSITION_DEBOUNCE_MS + 1);
    });
    expect(send).not.toHaveBeenCalled();
    fireEvent.pointerDown(window);
    act(() => {
      vi.advanceTimersByTime(VIEW_POSITION_DEBOUNCE_MS + 1);
    });
    expect(send).toHaveBeenCalledWith({ type: 'view_position.set', page: 'chat', id: 'c1' });
  });

  it('reports a chat at the latest message with no seq', () => {
    const { send } = mount('/chats/c1');
    fireEvent.keyDown(window);
    act(() => scrollTo('c1', null));
    act(() => {
      vi.advanceTimersByTime(VIEW_POSITION_DEBOUNCE_MS + 1);
    });
    expect(send).toHaveBeenLastCalledWith({ type: 'view_position.set', page: 'chat', id: 'c1' });
  });

  it('neither adopts nor reports while "Sync position" is off', () => {
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_PREFERENCES, syncPosition: false },
      loaded: true,
    });
    const { send } = mount('/jobs');
    act(() => useViewPositionStore.getState().applyUpdated(remote(), 'desk'));
    expect(shownPath()).toBe('/jobs');
    fireEvent.pointerDown(window);
    act(() => scrollTo('c1', 3));
    act(() => {
      vi.advanceTimersByTime(VIEW_POSITION_DEBOUNCE_MS + 1);
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('waits for the preferences to load before adopting the launch snapshot', () => {
    usePreferencesStore.setState({ loaded: false });
    mount('/jobs');
    act(() => useViewPositionStore.getState().applyUpdated(remote(), 'desk'));
    expect(shownPath()).toBe('/jobs');
    act(() => usePreferencesStore.setState({ loaded: true }));
    expect(shownPath()).toBe('/chats/c9?seq=5');
  });
});
