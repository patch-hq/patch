// Where the agent's browser may be sent (spec/02 § Browser — Addresses).

import type { Page, Response } from 'playwright';

/**
 * The page an address opens. Web pages and `about:blank` alone: `file:`, `view-source:` and `chrome:`
 * show this host's files and the browser's own settings. Chromium itself stops a page, a link or a
 * redirect from going to those.
 */
export function pageAt(address: string): string {
  const isBareLocal = /^(localhost|127\.0\.0\.1)([:/?#]|$)/i.test(address);
  const url = new URL(isBareLocal ? `http://${address}` : address);
  const isBlank = url.protocol === 'about:' && url.pathname === 'blank';
  if (url.protocol !== 'http:' && url.protocol !== 'https:' && !isBlank) {
    throw new Error(`the browser opens only http and https addresses, not ${url.protocol}`);
  }
  return url.href;
}

/** Sends a page to an address, and the only way this host does. */
export async function goTo(
  page: Page,
  address: string,
  options?: Parameters<Page['goto']>[1],
): Promise<Response | null> {
  return page.goto(pageAt(address), options);
}

/**
 * What the user typed into the address bar, as an address: a URL as it is, a
 * bare domain over https, anything else a web search. `javascript:` is a
 * search, as it is in Chrome's own address bar.
 */
export function addressToUrl(text: string): string {
  const t = text.trim();
  if (/^(https?|file|about|data|chrome):/i.test(t)) return t;
  if (/^localhost(:\d+)?(\/.*)?$/i.test(t) || /^127\.0\.0\.1(:\d+)?(\/.*)?$/.test(t)) {
    return `http://${t}`;
  }
  if (!/\s/.test(t) && /^[^\s/:]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(t)) return `https://${t}`;
  return `https://www.google.com/search?q=${encodeURIComponent(t)}`;
}
