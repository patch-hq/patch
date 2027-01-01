// Files the server serves, for the parts of the app that need a URL a native
// component can open (an Image, a WebView, the OS). Callers pass the server's
// bare path: a native component sends no credential, so what it is given carries
// a link (spec/01 § Links). On a direct route that is the server's own URL with
// the link on it. On a relayed route (spec/10 § Relay) there is no such
// URL — the server is only reachable through the tunnel `fetch` carries — so the
// file is fetched through it into the cache and the local file is what is shown.
// An HTML page is never made a local file, which could reach the others: it is
// held as its text.

import React from 'react';
import * as FileSystem from 'expo-file-system/legacy';
import { toBase64Url } from '@patch/relay';
import { api, fileErrorText, mediaLink, pageLink, useMediaLink } from '@patch/client';
import { apiUrl, getRoute } from '../config';

/** True when this device reaches its server through a relay. */
export function isRelayed(): boolean {
  return getRoute()?.kind === 'relay';
}

/** What a WebView is given to show: an address, or an HTML page's own text. */
export type PageSource = { uri: string } | { html: string };

const copies = new Map<string, Promise<PageSource>>();

export function standardBase64(bytes: Uint8Array): string {
  const url = toBase64Url(bytes);
  return url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (url.length % 4)) % 4);
}

/** A server path as an address; anything with a scheme (`file:`, `http:`) is one already. */
export function absoluteUrl(address: string): string {
  return address.startsWith('/') ? apiUrl(address) : address;
}

/** What names a file however it is linked: the address without its link, which changes. */
export function fileKey(address: string): string {
  if (!address.startsWith('/')) return address;
  const [path = '', query = ''] = address.split('?');
  const rest = query
    .split('&')
    .filter((part) => part !== '' && !/^(link|sig)=/.test(part))
    .join('&');
  return apiUrl(rest === '' ? path : `${path}?${rest}`);
}

/** The URL that opens `address` now, with its read link when it is a server file. */
export async function servedUrl(address: string): Promise<string> {
  return address.startsWith('/') ? apiUrl(await mediaLink(address)) : address;
}

function cacheName(url: string): string {
  let h = 5381;
  for (let i = 0; i < url.length; i++) h = ((h << 5) + h + url.charCodeAt(i)) | 0;
  const tail = (url.split('?')[0] ?? '').split('/').pop() ?? 'file';
  return `served-${(h >>> 0).toString(36)}-${tail.replace(/[^A-Za-z0-9._-]/g, '_')}`;
}

/**
 * A URL a native component can open for the file at `address`: the linked URL on
 * a direct route, a local copy fetched through the tunnel on a relayed one. A
 * copy already fetched needs no link, so it opens with no connection.
 * NO FALLBACK: a failed link or fetch rejects with the server's own answer.
 */
export async function localUriFor(address: string): Promise<string> {
  // A file already on the phone (a picked image not yet sent) needs no copy.
  if (/^(file|content|data):/.test(address)) return address;
  if (!isRelayed()) return servedUrl(address);
  const copy = await copyOf(address);
  if ('html' in copy) throw new Error(`${fileKey(address)} is a page, not a file`);
  return copy.uri;
}

/** The copy of `address` fetched through the tunnel, made once. */
function copyOf(address: string): Promise<PageSource> {
  const key = fileKey(address);
  const existing = copies.get(key);
  if (existing) return existing;
  const made = (async (): Promise<PageSource> => {
    const res = await fetch(await servedUrl(address));
    if (!res.ok) throw new Error(`${key} returned HTTP ${res.status}`);
    if (/^text\/html\b/i.test(res.headers.get('content-type') ?? '')) {
      return { html: await res.text() };
    }
    const path = `${FileSystem.cacheDirectory}${cacheName(key)}`;
    await FileSystem.writeAsStringAsync(
      path,
      standardBase64(new Uint8Array(await res.arrayBuffer())),
      {
        encoding: FileSystem.EncodingType.Base64,
      },
    );
    return { uri: path };
  })();
  copies.set(key, made);
  made.catch(() => copies.delete(key));
  return made;
}

/** The bytes of the image at `address`, on whichever route the device is on, as base64. */
export async function base64Of(address: string): Promise<string> {
  const uri = await localUriFor(address);
  if (/^(file|content):/.test(uri)) {
    return FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
  }
  if (uri.startsWith('data:')) return uri.slice(uri.indexOf(',') + 1);
  const res = await fetch(uri);
  if (!res.ok) throw new Error(`${address} returned HTTP ${res.status}`);
  return standardBase64(new Uint8Array(await res.arrayBuffer()));
}

/** Drop the fetched copy of `address` so the next open fetches it again. */
export function forgetServed(address: string): void {
  copies.delete(fileKey(address));
}

/** Test seam: forget fetched copies. */
export function __resetServedFiles(): void {
  copies.clear();
}

interface Loaded<T> {
  value: T | null;
  error: string | null;
}

/** What `load` resolves to for `key`, as state; nothing while `key` is null. */
function useLoaded<T>(key: string | null, load: () => Promise<T>): Loaded<T> {
  const [state, setState] = React.useState<Loaded<T> & { for: string | null }>({
    for: null,
    value: null,
    error: null,
  });
  React.useEffect(() => {
    if (key === null) return;
    let live = true;
    load().then(
      (value) => live && setState({ for: key, value, error: null }),
      (e: Error) => live && setState({ for: key, value: null, error: e.message }),
    );
    return () => {
      live = false;
      // Opened again later, it is loaded again: a link held from last time may have stopped.
      setState({ for: null, value: null, error: null });
    };
    // `load` is a new function each render; `key` names what it loads.
  }, [key]);
  return state.for === key ? state : { value: null, error: null };
}

/** `localUriFor` as state: null until it is ready, `error` if it failed. */
export function useLocalUri(address: string | null): { uri: string | null; error: string | null } {
  const relayed = isRelayed();
  const link = useMediaLink(relayed ? null : address);
  const copy = useLoaded(relayed ? address : null, () => localUriFor(address!));
  if (relayed) return { uri: copy.value, error: copy.error };
  return { uri: link.url === null ? null : absoluteUrl(link.url), error: link.error };
}

/** An image on a host's disk, which no link opens: read with the credential, as a data URI. */
export function useHostImage(
  hostId: string,
  path: string,
): { uri: string | null; error: string | null } {
  const { value, error } = useLoaded(`${hostId}\n${path}`, async () => {
    try {
      const bytes = await new Response(await api.hostFileRaw(hostId, path)).arrayBuffer();
      return `data:image/*;base64,${standardBase64(new Uint8Array(bytes))}`;
    } catch (e) {
      throw new Error(fileErrorText(e));
    }
  });
  return { uri: value, error };
}

/** `base64Of` as state: null until it is ready, `error` if it failed. */
export function useBase64(address: string): { base64: string | null; error: string | null } {
  const { value, error } = useLoaded(address, () => base64Of(address));
  return { base64: value, error };
}

/**
 * What the viewer shows for `address`. On a direct route the link of an HTML `page`
 * may also save the page's state; a copy on a relayed route has no server to save to.
 */
export function usePageSource(
  address: string | null,
  page: boolean,
  rev: number,
): { source: PageSource | null; error: string | null } {
  const { value, error } = useLoaded(
    address === null ? null : `${rev}#${page}#${address}`,
    async (): Promise<PageSource> => {
      if (isRelayed()) return copyOf(address!);
      const linked = page && address!.startsWith('/');
      return { uri: linked ? apiUrl(await pageLink(address!)) : await servedUrl(address!) };
    },
  );
  return { source: value, error };
}
