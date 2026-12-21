// spec/14 § Links and web tabs — the web tab's address row over a <webview>: the page's own
// events feed the tab's title and icon, and the buttons drive the webview.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { WebPane } from '../components/WebPane.js';
import { useLayoutStore } from '../stores/layoutStore.js';

const setPage = vi.fn();

function webview(): HTMLElement & Record<string, unknown> {
  return screen.getByTestId('web-pane-view') as HTMLElement & Record<string, unknown>;
}

function fire(el: HTMLElement, name: string, detail: object = {}): void {
  act(() => {
    el.dispatchEvent(Object.assign(new Event(name), detail));
  });
}

describe('WebPane', () => {
  beforeEach(() => {
    setPage.mockClear();
    useLayoutStore.setState({ setPage });
  });

  it('loads the tab URL in a webview and shows it in the address row', () => {
    render(<WebPane tabId="t1" url="https://example.com/a" />);
    expect(webview().getAttribute('src')).toBe('https://example.com/a');
    expect(screen.getByTestId('web-pane-address')).toHaveTextContent('https://example.com/a');
    expect(screen.getByTestId('web-pane-back')).toBeDisabled();
  });

  it('reports the page title and icon as they arrive, and follows navigation', () => {
    render(<WebPane tabId="t1" url="https://example.com/a" />);
    const el = webview();
    Object.assign(el, {
      getURL: () => 'https://example.com/b',
      canGoBack: () => true,
      canGoForward: () => false,
    });
    fire(el, 'page-title-updated', { title: 'Example B' });
    expect(setPage).toHaveBeenLastCalledWith('t1', { title: 'Example B' });
    fire(el, 'page-favicon-updated', { favicons: ['https://example.com/i.png'] });
    expect(setPage).toHaveBeenLastCalledWith('t1', {
      title: 'Example B',
      favicon: 'https://example.com/i.png',
    });
    fire(el, 'did-navigate');
    expect(screen.getByTestId('web-pane-address')).toHaveTextContent('https://example.com/b');
    expect(screen.getByTestId('web-pane-back')).toBeEnabled();
    expect(screen.getByTestId('web-pane-forward')).toBeDisabled();
  });

  it('drives the webview from its buttons', () => {
    render(<WebPane tabId="t1" url="https://example.com/a" />);
    const el = webview();
    Object.assign(el, {
      goBack: vi.fn(),
      goForward: vi.fn(),
      reload: vi.fn(),
      getURL: () => 'https://example.com/a',
      canGoBack: () => true,
      canGoForward: () => true,
    });
    fire(el, 'did-navigate');
    fireEvent.click(screen.getByTestId('web-pane-back'));
    fireEvent.click(screen.getByTestId('web-pane-forward'));
    fireEvent.click(screen.getByTestId('web-pane-reload'));
    expect(el['goBack']).toHaveBeenCalled();
    expect(el['goForward']).toHaveBeenCalled();
    expect(el['reload']).toHaveBeenCalled();
  });

  it('opens the current page in the real browser', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    render(<WebPane tabId="t1" url="https://example.com/a" />);
    fireEvent.click(screen.getByTestId('web-pane-external'));
    expect(open).toHaveBeenCalledWith('https://example.com/a', '_blank', 'noopener');
  });

  it('says so when the page fails to load, and clears it on the next navigation', () => {
    render(<WebPane tabId="t1" url="https://example.com/a" />);
    const el = webview();
    Object.assign(el, {
      getURL: () => 'https://example.com/a',
      canGoBack: () => false,
      canGoForward: () => false,
    });
    fire(el, 'did-fail-load', { errorDescription: 'ERR_NAME_NOT_RESOLVED', isMainFrame: true });
    expect(screen.getByTestId('web-pane-error')).toHaveTextContent('ERR_NAME_NOT_RESOLVED');
    fire(el, 'did-navigate');
    expect(screen.queryByTestId('web-pane-error')).toBeNull();
  });
});
