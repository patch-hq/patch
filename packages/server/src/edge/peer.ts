// Who is on the other end of a request or socket, decided once and before
// authentication. Nothing else in the server reads a remote address or a
// forwarding header.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { isIP } from 'node:net';

/** The one forwarding header a local proxy is believed on (`PATCH_TRUSTED_PROXY`). */
export const TRUSTED_PROXIES = ['none', 'x-forwarded-for', 'cf-connecting-ip'] as const;
export type TrustedProxy = (typeof TRUSTED_PROXIES)[number];

export interface Peer {
  /**
   * What limits are counted against. An IP address when one is known; `relay`
   * for everything the relay tunnel carries (the tunnel hides the device's
   * address), and `unix` for a Unix-socket remote that named no one.
   */
  address: string;
  /** `direct`: the remote itself. `proxy`: a proxy on this machine spoke for it. `relay`: it came through the relay tunnel. */
  kind: 'direct' | 'proxy' | 'relay';
  /** Through the relay: the tunnel's own id for the device (`signedIn`). */
  device?: string;
}

/**
 * Stamped by this server's own relay tunnel on everything it forwards. The
 * value is made per process and never leaves it, so only the tunnel can show it.
 */
export const RELAY_MARKER = {
  name: 'x-patch-relayed',
  value: randomBytes(32).toString('base64url'),
} as const;

/** Beside the marker, the tunnel's id for the device a request came from. Read only with the marker. */
export const RELAY_DEVICE_HEADER = 'x-patch-relay-device';

/** Headers a proxy adds to say it is speaking for someone else. */
const FORWARDING_HEADERS = [
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'forwarded',
  'cf-connecting-ip',
  'x-real-ip',
  'via',
] as const;

export function isLoopbackAddress(ip: string): boolean {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1] ?? ip;
  return isIP(v4) === 4 ? v4.startsWith('127.') : v4 === '::1';
}

function sameSecret(given: string, secret: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The address the trusted header names: its last entry, which is the hop the proxy itself wrote. */
function forwardedAddress(headers: IncomingHttpHeaders, header: string): string | undefined {
  const raw = headers[header];
  const last = (Array.isArray(raw) ? raw.join(',') : (raw ?? '')).split(',').pop()?.trim();
  return last && isIP(last) !== 0 ? last : undefined;
}

/**
 * `remote` is the socket's remote address, undefined for a Unix socket. Only a
 * remote on this machine can be a proxy or the relay tunnel; from anyone else
 * every forwarding header and the relay marker are the caller's own words and
 * are not read.
 */
export function peerOf(
  remote: string | undefined,
  headers: IncomingHttpHeaders,
  trustedProxy: TrustedProxy,
): Peer {
  if (remote !== undefined && !isLoopbackAddress(remote))
    return { address: remote, kind: 'direct' };
  const marker = headers[RELAY_MARKER.name];
  if (typeof marker === 'string' && sameSecret(marker, RELAY_MARKER.value)) {
    const device = headers[RELAY_DEVICE_HEADER];
    return {
      address: 'relay',
      kind: 'relay',
      ...(typeof device === 'string' ? { device } : {}),
    };
  }
  const local = remote ?? 'unix';
  if (!FORWARDING_HEADERS.some((h) => headers[h] !== undefined)) {
    return { address: local, kind: 'direct' };
  }
  const named = trustedProxy === 'none' ? undefined : forwardedAddress(headers, trustedProxy);
  return { address: named ?? local, kind: 'proxy' };
}

/**
 * A peer's address as limits count it, which for the relay is every relayed
 * device together: `callerKey` tells those apart. The kind is part of it, so a
 * program on this machine is never counted with the callers a proxy or the
 * tunnel speaks for, whose address can be the same loopback one.
 */
export function limitKey(peer: Peer): string {
  return `${peer.kind}|${peer.address}`;
}

/**
 * One caller, as finely as it can be told apart: a relayed device by the
 * tunnel's id for it, anyone else by what their limits are counted under. A
 * device gets a new id by reconnecting, so whatever is counted per caller needs
 * a bound on the total too.
 */
export function callerKey(peer: Peer): string {
  return peer.device === undefined ? limitKey(peer) : `${limitKey(peer)}|${peer.device}`;
}

/** The caller is a program on the server's own machine, so `localhost` there is this server. */
export function peerIsHere(peer: Peer): boolean {
  return peer.kind === 'direct' && isLoopbackAddress(peer.address);
}
