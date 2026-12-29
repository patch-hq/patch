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
   * An IP address when one is known; `relay`
   * for everything the relay tunnel carries (the tunnel hides the device's
   * address), and `unix` for a Unix-socket remote that named no one.
   */
  address: string;
  /** `direct`: the remote itself. `proxy`: a proxy on this machine spoke for it. `relay`: it came through the relay tunnel. */
  kind: 'direct' | 'proxy' | 'relay';
  /**
   * A direct remote on the server's own machine. A proxy there reads the same only if it adds no forwarding
   * header and also hides the name it was asked for.
   */
  here?: true;
  /** Through the relay: the tunnel's own id for the device (`signedIn`), new each time it connects. */
  device?: string;
  /** Through a relay that says: what stands for the device's address, the same when it reconnects. */
  from?: string;
}

/**
 * Stamped by this server's own relay tunnel on everything it forwards. The
 * value is made per process and never leaves it, so only the tunnel can show it.
 */
export const RELAY_MARKER = {
  name: 'x-patch-relayed',
  value: randomBytes(32).toString('base64url'),
} as const;

/**
 * Beside the marker, the tunnel's id for the device a request came from, then `.`
 * and what stands for its address when the relay says. Read only with the marker.
 */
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

/** Whether a request names this machine as itself, or by the address it reached: a proxy passes on the name it was asked for. */
function asksForThisMachine(host: string | undefined, own: string | undefined): boolean {
  const name = (host ?? 'localhost').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  return name === 'localhost' || name === own?.replace(/^::ffff:/i, '') || isLoopbackAddress(name);
}

/** The address the trusted header names: its last entry, which is the hop the proxy itself wrote. */
function forwardedAddress(headers: IncomingHttpHeaders, header: string): string | undefined {
  const raw = headers[header];
  const last = (Array.isArray(raw) ? raw.join(',') : (raw ?? '')).split(',').pop()?.trim();
  return last && isIP(last) !== 0 ? last : undefined;
}

/**
 * `remote` is the socket's remote address, undefined for a Unix socket, and
 * `own` the server's end of it: they are equal when this machine calls itself.
 * Only a remote on this machine can be a proxy or the relay tunnel; from anyone
 * else every forwarding header and the relay marker are the caller's own words
 * and are not read.
 */
export function peerOf(
  remote: string | undefined,
  headers: IncomingHttpHeaders,
  trustedProxy: TrustedProxy,
  own?: string,
): Peer {
  if (remote !== undefined && remote !== own && !isLoopbackAddress(remote))
    return { address: remote, kind: 'direct' };
  const marker = headers[RELAY_MARKER.name];
  if (typeof marker === 'string' && sameSecret(marker, RELAY_MARKER.value)) {
    const [device, from] = headers[RELAY_DEVICE_HEADER]?.toString().split('.') ?? [];
    return {
      address: 'relay',
      kind: 'relay',
      ...(device ? { device } : {}),
      ...(from ? { from } : {}),
    };
  }
  const local = remote ?? 'unix';
  const forwarded = FORWARDING_HEADERS.some((h) => headers[h] !== undefined);
  if (!forwarded && asksForThisMachine(headers.host, own)) {
    return { address: local, kind: 'direct', here: true };
  }
  const named = trustedProxy === 'none' ? undefined : forwardedAddress(headers, trustedProxy);
  return { address: named ?? local, kind: 'proxy' };
}

/**
 * What a peer's limits are counted under. The kind is part of it, so a program
 * on this machine is never counted with the callers a proxy or the tunnel
 * speaks for, whose address can be the same loopback one. A relayed device is
 * counted by what stands for its address. A relay that does not say leaves only
 * its id, new each time it connects, so the edge also limits those as a whole.
 */
export function callerKey(peer: Peer): string {
  const key = `${peer.kind}|${peer.address}`;
  const device = peer.from ?? peer.device;
  return device === undefined ? key : `${key}|${device}`;
}
