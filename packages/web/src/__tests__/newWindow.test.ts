// spec/14 § New windows — lib/newWindow.ts. On the desktop shell these go
// through the Electron bridge (`window.patch.openWindow`); in a plain
// browser tab, where there is no bridge, they fall back to `window.open`
// under the SPA's `/app` base path.

import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  openRefInNewWindow,
  openNewChatInNewWindow,
  openSidebarInNewWindow,
  SIDEBAR_WINDOW_SIZE,
} from '../lib/newWindow.js';
import { useNewChatDraftStore } from '@patch/client';

afterEach(() => {
  delete (window as unknown as { patch?: unknown }).patch;
  vi.restoreAllMocks();
  useNewChatDraftStore.setState({ drafts: {}, order: [] });
});

describe('openRefInNewWindow', () => {
  it('desktop: asks the bridge to open the ref’s path as its own layout, sidebar hidden, no size', () => {
    const openWindow = vi.fn();
    (window as unknown as { patch?: unknown }).patch = { openWindow };
    openRefInNewWindow({ kind: 'chat', chatId: 'c1' });
    expect(openWindow).toHaveBeenCalledWith('/chats/c1?tabWindow=1&sidebar=hidden', undefined);
  });

  it('browser: falls back to window.open under /app, noopener, new tab', () => {
    const spy = vi.spyOn(window, 'open').mockReturnValue(null);
    openRefInNewWindow({ kind: 'terminal', chatId: 'c1' });
    expect(spy).toHaveBeenCalledWith(
      '/app/chats/c1/terminal?tabWindow=1&sidebar=hidden',
      '_blank',
      'noopener',
    );
  });

  // A chat opened from a search result jumps to its message; the window must land there too.
  it('carries a chat’s jump target', () => {
    const openWindow = vi.fn();
    (window as unknown as { patch?: unknown }).patch = { openWindow };
    openRefInNewWindow({ kind: 'chat', chatId: 'c1' }, 42);
    expect(openWindow).toHaveBeenCalledWith(
      '/chats/c1?tabWindow=1&sidebar=hidden&seq=42',
      undefined,
    );
  });

  it('keeps the ref’s own query', () => {
    const openWindow = vi.fn();
    (window as unknown as { patch?: unknown }).patch = { openWindow };
    openRefInNewWindow({ kind: 'file', chatId: 'c1', path: 'src/a.ts' });
    expect(openWindow).toHaveBeenCalledWith(
      '/chats/c1/file?path=src%2Fa.ts&tabWindow=1&sidebar=hidden',
      undefined,
    );
  });

  it('leaves the CURRENT window alone — it only ever calls the bridge/window.open', () => {
    const openWindow = vi.fn();
    (window as unknown as { patch?: unknown }).patch = { openWindow };
    const before = window.location.href;
    openRefInNewWindow({ kind: 'jobs' });
    expect(window.location.href).toBe(before);
  });
});

describe('openNewChatInNewWindow', () => {
  it('desktop: mints a fresh draft and asks the bridge to open it with sidebar hidden', () => {
    const openWindow = vi.fn();
    (window as unknown as { patch?: unknown }).patch = { openWindow };
    openNewChatInNewWindow();
    const ids = Object.keys(useNewChatDraftStore.getState().drafts);
    expect(ids).toHaveLength(1);
    expect(openWindow).toHaveBeenCalledWith(
      `/chats/new?draft=${ids[0]}&tabWindow=1&sidebar=hidden`,
      undefined,
    );
  });

  it('browser: falls back to window.open with the same minted draft path', () => {
    const spy = vi.spyOn(window, 'open').mockReturnValue(null);
    openNewChatInNewWindow();
    const ids = Object.keys(useNewChatDraftStore.getState().drafts);
    expect(spy).toHaveBeenCalledWith(
      `/app/chats/new?draft=${ids[0]}&tabWindow=1&sidebar=hidden`,
      '_blank',
      'noopener',
    );
  });

  it('leaves the CURRENT window alone — it only ever calls the bridge/window.open, never navigates', () => {
    const openWindow = vi.fn();
    (window as unknown as { patch?: unknown }).patch = { openWindow };
    const before = window.location.href;
    openNewChatInNewWindow();
    expect(window.location.href).toBe(before);
  });

  it('purges blank drafts and leaves an in-progress one intact, same as the normal New chat action', () => {
    const st = useNewChatDraftStore.getState();
    const withText = st.create();
    st.update(withText, { text: 'half-written thought' });
    const blank = st.create();
    const openWindow = vi.fn();
    (window as unknown as { patch?: unknown }).patch = { openWindow };
    openNewChatInNewWindow();
    const drafts = useNewChatDraftStore.getState().drafts;
    expect(drafts[withText]?.text).toBe('half-written thought');
    expect(drafts[blank]).toBeUndefined();
    expect(Object.keys(drafts)).toHaveLength(2);
  });
});

describe('openSidebarInNewWindow', () => {
  it('desktop: asks the bridge to open /sidebar-window at a sidebar width', () => {
    const openWindow = vi.fn();
    (window as unknown as { patch?: unknown }).patch = { openWindow };
    openSidebarInNewWindow();
    expect(openWindow).toHaveBeenCalledWith('/sidebar-window', SIDEBAR_WINDOW_SIZE);
  });

  it('browser: window.open carries the same size in the features string', () => {
    const spy = vi.spyOn(window, 'open').mockReturnValue(null);
    openSidebarInNewWindow();
    expect(spy).toHaveBeenCalledWith(
      '/app/sidebar-window',
      '_blank',
      `noopener,width=${SIDEBAR_WINDOW_SIZE.width},height=${SIDEBAR_WINDOW_SIZE.height}`,
    );
  });

  // spec/14 § Layout — desktop: the sidebar drags between 200 and 600, and a
  // detached one opens somewhere inside that, not at a document's width.
  it('opens at a width the docked sidebar could itself be dragged to', () => {
    expect(SIDEBAR_WINDOW_SIZE.width).toBeGreaterThanOrEqual(200);
    expect(SIDEBAR_WINDOW_SIZE.width).toBeLessThanOrEqual(600);
  });
});
