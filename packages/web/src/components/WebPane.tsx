// WebPane — an external page open as a tab (spec/14 § Links and web tabs). The address row
// is ArtifactPane's, over an Electron <webview> laid out like any other element (the shell
// decides its session: `will-attach-webview` in desktop main). The tab's ref
// is the URL it was opened at; where the page has since gone lives in the webview alone.
import { createElement, useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { ArrowLeft, ArrowRight, ExternalLink, RotateCw } from 'lucide-react';
import type { Tab } from '../model/types.js';
import { useLayoutStore } from '../stores/layoutStore.js';

/** The slice of Electron's <webview> element this pane drives. */
interface WebviewElement extends HTMLElement {
  goBack(): void;
  goForward(): void;
  reload(): void;
  canGoBack(): boolean;
  canGoForward(): boolean;
  getURL(): string;
}

interface Nav {
  url: string;
  canGoBack: boolean;
  canGoForward: boolean;
}

export function WebPane({ tabId, url }: { tabId: string; url: string }): JSX.Element {
  const view = useRef<WebviewElement | null>(null);
  const [nav, setNav] = useState<Nav>({ url, canGoBack: false, canGoForward: false });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const el = view.current;
    if (!el) return;
    const navigated = (): void => {
      setError(null);
      setNav({ url: el.getURL(), canGoBack: el.canGoBack(), canGoForward: el.canGoForward() });
    };
    let page: NonNullable<Tab['page']> = { title: new URL(url).host };
    const report = (next: Partial<typeof page>): void => {
      page = { ...page, ...next };
      useLayoutStore.getState().setPage(tabId, page);
    };
    const titled = (e: Event): void => report({ title: (e as Event & { title: string }).title });
    const iconed = (e: Event): void =>
      report({ favicon: (e as Event & { favicons: string[] }).favicons[0] });
    const failed = (e: Event): void => {
      const f = e as Event & { errorDescription: string; isMainFrame: boolean };
      if (f.isMainFrame) setError(f.errorDescription);
    };
    const handlers: Record<string, (e: Event) => void> = {
      'did-navigate': navigated,
      'did-navigate-in-page': navigated,
      'page-title-updated': titled,
      'page-favicon-updated': iconed,
      'did-fail-load': failed,
    };
    for (const [name, fn] of Object.entries(handlers)) el.addEventListener(name, fn);
    return () => {
      for (const [name, fn] of Object.entries(handlers)) el.removeEventListener(name, fn);
    };
  }, [tabId, url]);

  return (
    <div className="artifact-pane" data-testid="web-pane">
      <div className="artifact-pane-bar">
        <button
          type="button"
          className="artifact-pane-btn"
          aria-label="Back"
          title="Back"
          disabled={!nav.canGoBack}
          data-testid="web-pane-back"
          onClick={() => view.current?.goBack()}
        >
          <ArrowLeft size={14} aria-hidden />
        </button>
        <button
          type="button"
          className="artifact-pane-btn"
          aria-label="Forward"
          title="Forward"
          disabled={!nav.canGoForward}
          data-testid="web-pane-forward"
          onClick={() => view.current?.goForward()}
        >
          <ArrowRight size={14} aria-hidden />
        </button>
        <button
          type="button"
          className="artifact-pane-btn"
          aria-label="Reload"
          title="Reload"
          data-testid="web-pane-reload"
          onClick={() => view.current?.reload()}
        >
          <RotateCw size={14} aria-hidden />
        </button>
        <div className="artifact-pane-address" data-testid="web-pane-address">
          <span className="artifact-pane-title">{nav.url}</span>
        </div>
        <button
          type="button"
          className="artifact-pane-btn"
          aria-label="Open in browser"
          title="Open in browser"
          data-testid="web-pane-external"
          onClick={() => window.open(nav.url, '_blank', 'noopener')}
        >
          <ExternalLink size={14} aria-hidden />
        </button>
      </div>
      {error !== null && <div data-testid="web-pane-error">{error}</div>}
      {createElement('webview', {
        ref: view,
        className: 'artifact-pane-frame web-pane-view',
        'data-testid': 'web-pane-view',
        src: url,
      })}
    </div>
  );
}
