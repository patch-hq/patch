// Link clicks (spec/14 § Links and web tabs): in-app shift-clicks are swallowed, a plain click on an
// external http(s) link opens a web tab on desktop and a browser tab on the web surface, and
// the browser's own "somewhere else" gestures are left alone.

import type { JSX } from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter, Link } from 'react-router-dom';
import { useLinkClick } from '../lib/linkClick.js';
import { openRef } from '../lib/open.js';

vi.mock('../lib/open.js', () => ({ openRef: vi.fn() }));

function Harness(): JSX.Element {
  useLinkClick();
  return (
    <MemoryRouter>
      <Link to="/chats/c1" data-testid="in-app">
        in-app
      </Link>
      <a href="https://example.com/doc" data-testid="external">
        external
      </a>
      <a href="https://example.com/blank" target="_blank" rel="noreferrer" data-testid="blank">
        blank
      </a>
      <a href="mailto:a@b.c" data-testid="mail">
        mail
      </a>
      <button type="button" data-testid="btn">
        button
      </button>
    </MemoryRouter>
  );
}

const setBridge = (bridge: unknown): void => {
  (window as unknown as { patch?: unknown }).patch = bridge;
};

describe('useLinkClick', () => {
  beforeEach(() => vi.mocked(openRef).mockClear());
  afterEach(() => {
    cleanup();
    setBridge(undefined);
    vi.restoreAllMocks();
  });

  it('cancels a shift-click on an in-app link so the browser never reloads the window', () => {
    render(<Harness />);
    expect(fireEvent.click(screen.getByTestId('in-app'), { shiftKey: true, button: 0 })).toBe(
      false,
    );
  });

  it('leaves a shift-click that is not on a link, and a non-left click, alone', () => {
    render(<Harness />);
    expect(fireEvent.click(screen.getByTestId('btn'), { shiftKey: true, button: 0 })).toBe(true);
    expect(fireEvent.click(screen.getByTestId('in-app'), { shiftKey: true, button: 1 })).toBe(true);
  });

  it('opens a plain click on an external link as a web tab where the shell offers them', () => {
    setBridge({ webTabs: true });
    render(<Harness />);
    expect(fireEvent.click(screen.getByTestId('external'), { button: 0 })).toBe(false);
    expect(openRef).toHaveBeenCalledWith({ kind: 'web', url: 'https://example.com/doc' }, 'add');
  });

  it('opens a plain click on an external link in a new browser tab on the web surface', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    render(<Harness />);
    expect(fireEvent.click(screen.getByTestId('external'), { button: 0 })).toBe(false);
    expect(open).toHaveBeenCalledWith('https://example.com/doc', '_blank', 'noopener');
    expect(openRef).not.toHaveBeenCalled();
  });

  it.each([
    ['shift', { shiftKey: true }],
    ['meta', { metaKey: true }],
    ['ctrl', { ctrlKey: true }],
  ])('leaves a %s-click on an external link to the browser', (_n, mods) => {
    setBridge({ webTabs: true });
    render(<Harness />);
    expect(fireEvent.click(screen.getByTestId('external'), { button: 0, ...mods })).toBe(true);
    expect(openRef).not.toHaveBeenCalled();
  });

  it('leaves target=_blank and non-http(s) links alone', () => {
    setBridge({ webTabs: true });
    render(<Harness />);
    expect(fireEvent.click(screen.getByTestId('blank'), { button: 0 })).toBe(true);
    expect(fireEvent.click(screen.getByTestId('mail'), { button: 0 })).toBe(true);
    expect(openRef).not.toHaveBeenCalled();
  });

  it('opens a framed page’s link in the desktop app only for a live click in that page', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const activation = { isActive: true };
    vi.stubGlobal('navigator', Object.create(navigator, { userActivation: { value: activation } }));
    const frames = [0, 1].map(() => document.body.appendChild(document.createElement('iframe')));
    const [page, other] = frames as [HTMLIFrameElement, HTMLIFrameElement];
    const ask = (url: string): void => {
      const data = { type: 'patch:open-link', url };
      const source = page.contentWindow;
      window.dispatchEvent(new MessageEvent('message', { data, source }));
    };
    setBridge({});
    const { unmount } = render(<Harness />);

    ask('https://example.com/unclicked');
    other.focus();
    ask('https://example.com/another-page-clicked');
    page.focus();
    activation.isActive = false;
    ask('https://example.com/long-after');
    activation.isActive = true;
    ask('file:///etc/hosts');
    expect(open).not.toHaveBeenCalled();
    ask('https://example.com/clicked');
    expect(open.mock.calls).toEqual([['https://example.com/clicked', '_blank', 'noopener']]);

    unmount();
    // In a browser the page opens its own links.
    setBridge(undefined);
    render(<Harness />);
    ask('https://example.com/clicked');
    expect(open).toHaveBeenCalledTimes(1);
    for (const frame of frames) frame.remove();
    vi.unstubAllGlobals();
  });

  it("opens the shell's own request for a web tab, and stops once unmounted", () => {
    let send: (url: string) => void = () => undefined;
    const off = vi.fn();
    setBridge({
      onOpenWebTab: (cb: (url: string) => void) => {
        send = cb;
        return off;
      },
    });
    const { unmount } = render(<Harness />);
    send('https://example.org/x');
    expect(openRef).toHaveBeenCalledWith({ kind: 'web', url: 'https://example.org/x' }, 'add');
    unmount();
    expect(off).toHaveBeenCalled();
  });
});
