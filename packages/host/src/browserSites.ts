// Sites, and what of a browser profile belongs to them: a site is given exactly what a tab on it would be
// sent (spec/02 § State).

import type { StorageState } from './browser.js';

type Cookie = Record<string, unknown>;
/** A state to put into a profile, which may have either part. */
export type SomeState = Partial<StorageState>;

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

/** The site an address or a bare host name is on, or undefined when it is neither. */
export const siteOf = (text: string): string | undefined =>
  (webUrl(text) ?? (/^[^\s/?#@:]+(:\d+)?$/.test(text) ? webUrl(`https://${text}`) : undefined))
    ?.origin;

/**
 * Whether two addresses reach one server: a name may be written with its closing dot, and a server sends
 * http on to https. A browser keeps those apart as sites, and so does an approval for one.
 */
export function isSameServer(a: string, b: string): boolean {
  const server = (text: string) => webUrl(text)?.host.replace(/\.(?=:|$)/, '');
  const at = server(a);
  return at !== undefined && at === server(b);
}

export class Sites {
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

  /** Each site once. */
  list(): string[] {
    return [...new Set(this.urls.map((u) => u.origin))];
  }

  /** Whether all of the state is for these sites. */
  cover({ cookies = [], origins = [] }: SomeState): boolean {
    return (
      cookies.every((c) => this.hasCookie(c)) && origins.every((o) => this.hasOrigin(o.origin))
    );
  }
}

/** What a state gives each site: the names of its cookies and stored items, never their values. */
export function namesBySite({ cookies = [], origins = [] }: SomeState): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const add = (site: string, names: string[]) =>
    found.set(site, [...(found.get(site) ?? []), ...names]);
  for (const c of cookies) {
    const { host, subdomains } = cookieScope(c);
    const name = String(c['name']);
    if (host === '') {
      throw new Error(`the cookie ${name} names no site: give it a domain and path, or a url`);
    }
    add(subdomains ? `${host} and its subdomains` : host, [name]);
  }
  for (const { origin, localStorage } of origins) {
    const names = localStorage.map((item) => item.name);
    add(siteOf(origin) ?? origin, names);
  }
  return found;
}
