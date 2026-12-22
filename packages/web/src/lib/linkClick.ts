// Link clicks — spec/14 § "Links and web tabs". The one place that decides where a clicked
// anchor goes; the desktop shell's link policy (packages/desktop/src/link-policy.ts) only backs
// it up.
//
//   - An in-app link navigates through the router. A shift-click on one is swallowed: React
//     Router leaves modified clicks to the browser, whose "open in another tab" would here be a
//     full same-origin page load that throws away the socket, drafts and open editor. Shift
//     means range-select instead (stores/selectionStore.ts).
//   - A plain click on an external http(s) link opens a web tab in the group it was clicked in
//     on desktop, and a new browser tab where a site can't be embedded (the web surface).
//   - A modified click or `target=_blank` is the browser's own "somewhere else": left alone.

import { useEffect } from 'react';
import { getDesktopBridge } from './desktopBridge.js';
import { openRef } from './open.js';

type Route = 'swallow' | 'web-tab' | 'browser-tab' | 'leave';

/** Where a click goes, or `leave` when the browser's own behaviour is the right one. */
export function routeClick(e: MouseEvent, webTabs: boolean): Route {
  if (e.button !== 0) return 'leave';
  const target = e.target;
  if (!(target instanceof Element)) return 'leave';
  const anchor = target.closest('a[href]');
  if (!(anchor instanceof HTMLAnchorElement)) return 'leave';
  if (anchor.origin === window.location.origin) return e.shiftKey ? 'swallow' : 'leave';
  if (anchor.protocol !== 'http:' && anchor.protocol !== 'https:') return 'leave';
  if (e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || anchor.target === '_blank')
    return 'leave';
  return webTabs ? 'web-tab' : 'browser-tab';
}

/** Install the click routing, and the shell's requests for a web tab, while the caller is mounted. */
export function useLinkClick(): void {
  useEffect(() => {
    const bridge = getDesktopBridge();
    // Capture phase: decided before React's own delegated handlers run.
    function onClick(e: MouseEvent): void {
      const route = routeClick(e, bridge?.webTabs === true);
      if (route === 'leave') return;
      e.preventDefault();
      if (route === 'swallow') return;
      const href = (e.target as Element).closest('a')!.href;
      if (route === 'web-tab') openRef({ kind: 'web', url: href }, 'add');
      else window.open(href, '_blank', 'noopener');
    }
    document.addEventListener('click', onClick, true);
    const off = bridge?.onOpenWebTab?.((url) => openRef({ kind: 'web', url }, 'add'));
    return () => {
      document.removeEventListener('click', onClick, true);
      off?.();
    };
  }, []);
}
