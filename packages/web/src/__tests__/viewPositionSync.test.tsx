// Handover (spec/05 § Handover): ref <-> position mapping, and the sync
// component's rules — adopt on launch / foreground, report only after use.

import {
  usePresenceStore,
  useRemotePositionStore,
  type Connection,
  usePreferencesStore,
  DEFAULT_PREFERENCES,
} from '@patch/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act, fireEvent } from '@testing-library/react';
import { positionFromRef, refFromPosition } from '../lib/viewPosition.js';
import { parseUrl } from '../layout/tabKinds.js';
import { bootLayout } from '../layout/boot.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { chat, shownPath, single } from './layoutFixtures.js';
import { ViewPositionSync, VIEW_POSITION_DEBOUNCE_MS } from '../components/ViewPositionSync.js';
import { useViewPositionStore } from '../stores/viewPositionStore.js';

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
  useLayoutStore.getState().load(single(ref ? [ref] : [{ kind: 'newChat', draft: 'd' }]));
  window.history.replaceState(null, '', path);
  const send = vi.fn();
  render(<ViewPositionSync ws={{ send } as unknown as Connection} />);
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

const arrive = (position: ReturnType<typeof remote>): void =>
  useRemotePositionStore.setState({ remote: { ...position, snapshot: false } });

describe('ViewPositionSync', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useViewPositionStore.setState({ handledAt: 0, scroll: null, launchTarget: false });
    useRemotePositionStore.setState({ remote: null });
    usePresenceStore.setState({ surfaceId: 'desk' });
    usePreferencesStore.setState({ preferences: DEFAULT_PREFERENCES, loaded: true });
  });
  afterEach(() => {
    cleanup();
    window.history.replaceState(null, '', '/');
    vi.useRealTimers();
  });

  it('adopts the other surface position when the launch snapshot arrives', () => {
    mount('/jobs');
    act(() => arrive(remote()));
    expect(shownPath()).toBe('/chats/c9?seq=5');
  });

  describe('a window opened at an address (a deep link, a reload)', () => {
    /** Boot as the app does: the URL names the page, the layout and address bar follow it. */
    function launchAt(path: string): () => void {
      localStorage.clear();
      window.history.replaceState(null, '', `/app${path}`);
      const stop = bootLayout();
      render(<ViewPositionSync ws={{ send: vi.fn() } as unknown as Connection} />);
      return stop;
    }

    it('keeps the chat the address names over the launch snapshot', () => {
      const stop = launchAt('/chats/c1');
      act(() => arrive(remote()));
      expect(shownPath()).toBe('/chats/c1');
      expect(location.pathname).toBe('/app/chats/c1');
      stop();
    });

    it('does not take that snapshot later either, when the same position comes again on a reconnect', () => {
      const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
      const stop = launchAt('/chats/c1');
      act(() => arrive(remote()));
      act(() => arrive(remote()));
      expect(shownPath()).toBe('/chats/c1');
      focus.mockRestore();
      stop();
    });

    it('still takes the launch snapshot when the address names nothing', () => {
      const stop = launchAt('');
      act(() => arrive(remote()));
      expect(shownPath()).toBe('/chats/c9?seq=5');
      expect(location.pathname).toBe('/app/chats/c9');
      stop();
    });
  });

  it.each(['/jobs?tabWindow=1&capture=1', '/jobs?tabWindow=1'])(
    'keeps the requested screen isolated in %s',
    (path) => {
      const { send } = mount(path);
      act(() => arrive(remote()));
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
    act(() => arrive(remote({ surfaceId: 'desk' })));
    expect(shownPath()).toBe('/chats/c9?seq=5');
  });

  it("ignores its own surface's echo once the launch snapshot has arrived", () => {
    mount('/jobs');
    act(() => arrive(remote({ updatedAt: 50 })));
    expect(shownPath()).toBe('/chats/c9?seq=5');
    act(() => arrive(remote({ surfaceId: 'desk', id: 'c2', updatedAt: 200 })));
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(shownPath()).toBe('/chats/c9?seq=5');
  });

  it('drops a position that arrives while the window is in use: the screen never moves under a hand', () => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    mount('/jobs');
    fireEvent.pointerDown(window);
    act(() => arrive(remote()));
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
    act(() => arrive(remote()));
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
    act(() => arrive(remote()));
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
    act(() => arrive(remote()));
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
    act(() => arrive(remote()));
    expect(shownPath()).toBe('/jobs');
    act(() => usePreferencesStore.setState({ loaded: true }));
    expect(shownPath()).toBe('/chats/c9?seq=5');
  });
});
