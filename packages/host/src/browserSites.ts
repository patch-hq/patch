// The sites a chat has open, and what of the shared browser profile belongs to them: what
// `patch_browser_state` covers for a chat that may not reach other chats (spec/02 § State).

import { agentsControlChatsOff } from '@patch/wire';
import type { StorageState } from './browser.js';

/** The state names a site the calling chat has no tab on. */
export class SiteNotOpenError extends Error {
  readonly code = 'agents_control_chats_off';
  constructor(sites: string[]) {
    super(
      agentsControlChatsOff(
        `patch_browser_state for ${sites.join(', ')}, where this chat has no tab open,`,
      ),
    );
    this.name = 'SiteNotOpenError';
  }
}

type Cookie = Record<string, unknown>;

const webUrl = (text: string): URL | undefined => {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  return url?.protocol === 'https:' || url?.protocol === 'http:' ? url : undefined;
};

/** Whether a browser gives this page `Secure` cookies. */
const isSecure = (url: URL): boolean =>
  url.protocol === 'https:' ||
  url.hostname === 'localhost' ||
  url.hostname.endsWith('.localhost') ||
  url.hostname === '127.0.0.1' ||
  url.hostname === '[::1]';

/** Where a cookie goes, from its `domain` (a leading dot takes in subdomains) or the `url` it is set for. */
function cookieScope(c: Cookie): { host: string; subdomains: boolean; secure: boolean } {
  const url = typeof c['url'] === 'string' ? webUrl(c['url']) : undefined;
  const domain = typeof c['domain'] === 'string' ? c['domain'].toLowerCase() : url?.hostname;
  return {
    host: (domain ?? '').replace(/^\./, ''),
    subdomains: domain?.startsWith('.') === true,
    secure: c['secure'] === true || url?.protocol === 'https:',
  };
}

export class OpenSites {
  private readonly urls: URL[];

  constructor(addresses: string[]) {
    this.urls = addresses.map(webUrl).filter((u) => u !== undefined);
  }

  hasOrigin(address: string): boolean {
    const origin = webUrl(address)?.origin;
    return origin !== undefined && this.urls.some((u) => u.origin === origin);
  }

  /** Whether one of the open pages' sites is sent this cookie, on whatever path. */
  hasCookie(cookie: Cookie): boolean {
    const { host, subdomains, secure } = cookieScope(cookie);
    return (
      host !== '' &&
      this.urls.some(
        (u) =>
          (u.hostname === host || (subdomains && u.hostname.endsWith(`.${host}`))) &&
          (!secure || isSecure(u)),
      )
    );
  }

  within(state: StorageState): StorageState {
    return {
      cookies: state.cookies.filter((c) => this.hasCookie(c)),
      origins: state.origins.filter((o) => this.hasOrigin(o.origin)),
    };
  }

  /** Refuses the whole state when any of it is for a site that is not open. */
  assertCover(state: { cookies: Cookie[]; origins: string[] }): void {
    const outside = [
      ...state.cookies.filter((c) => !this.hasCookie(c)).map((c) => cookieScope(c).host),
      ...state.origins.filter((o) => !this.hasOrigin(o)).map((o) => webUrl(o)?.origin ?? o),
    ];
    if (outside.length > 0) {
      throw new SiteNotOpenError([...new Set(outside.map((site) => site || 'an unnamed site'))]);
    }
  }
}
