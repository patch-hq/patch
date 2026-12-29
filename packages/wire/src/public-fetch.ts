// Requests to an address someone else named: a caller, an agent, or a document fetched for one. They go to the
// public internet and nowhere else, so nobody can use a server or a host to reach its own machine, its network or
// a cloud metadata service.

import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

// Two lists: one list would check an IPv4 address against the IPv6 ranges too, as the mapped address it has there.
const NOT_PUBLIC = { ipv4: new BlockList(), ipv6: new BlockList() };
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const)
  NOT_PUBLIC.ipv4.addSubnet(net, prefix, 'ipv4');
// The public IPv6 internet is 2000::/3; the last two carry an IPv4 address of anyone's choosing (Teredo, 6to4).
for (const [net, prefix] of [
  ['::', 3],
  ['4000::', 2],
  ['8000::', 1],
  ['2001::', 32],
  ['2002::', 16],
] as const)
  NOT_PUBLIC.ipv6.addSubnet(net, prefix, 'ipv6');

/** Loopback, private, link-local, shared (CGNAT / tailnet) and the other ranges that are not the public internet. */
export function isPrivateAddress(ip: string): boolean {
  const family = isIP(ip) === 4 ? 'ipv4' : 'ipv6';
  return NOT_PUBLIC[family].check(ip, family);
}

const MAX_REDIRECTS = 5;

/** The address `url`'s host has, or an error when any it has is not on the public internet. */
export async function publicAddressOf(url: URL): Promise<string> {
  const addresses = await lookup(url.hostname.replace(/^\[|\]$/g, ''), { all: true });
  if (addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new Error(`${url.origin} is on a private network, which nothing is fetched from`);
  }
  return addresses[0]!.address;
}

/**
 * `fetch` for such an address. A name that changes its address after the check still has to show a certificate for
 * that name before it is sent anything. A redirect names another address, so each is checked, and only a GET
 * follows one.
 */
export async function publicFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
  let url = new URL(input);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (url.protocol !== 'https:') throw new Error(`${url.origin} is not an https address`);
    await publicAddressOf(url);
    const res = await fetch(url, { ...init, redirect: 'manual' });
    const to = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (to === null) return res;
    await res.body?.cancel();
    if ((init.method ?? 'GET') !== 'GET') {
      throw new Error(`${url.origin} answered a ${init.method} with a redirect`);
    }
    url = new URL(to, url);
  }
  throw new Error(`${url.origin} redirected more than ${MAX_REDIRECTS} times`);
}
