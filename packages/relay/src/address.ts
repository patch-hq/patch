import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { toBase64Url } from './crypto.js';
import { utf8Encode } from './utf8.js';

/**
 * What a server is told in place of a device's address: the same for devices
 * counted as one address, and no way back to it without the relay's `key`.
 */
export function hiddenAddress(key: Uint8Array, ip: string): string {
  return toBase64Url(hmac(sha256, key, utf8Encode(countedAddress(ip)))).slice(0, 22);
}

/**
 * What an address is counted as for rate limits. An IPv6 caller is handed a
 * whole /64 and can use a new address in it for every request, so the /64 is
 * one caller; `bits` of 48 counts a whole site, which can hold 65,536 of them.
 * An IPv4 address, mapped or not, is counted as itself.
 */
export function countedAddress(ip: string, bits: 48 | 64 = 64): string {
  if (!ip.includes(':')) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (mapped) return mapped;
  // A trailing dotted quad stands for the last two groups, which are not counted.
  const [head = '', tail] = ip
    .replace(/%.*$/, '')
    .replace(/\d+\.\d+\.\d+\.\d+$/, '0:0')
    .split('::');
  const before = head ? head.split(':') : [];
  const after = tail ? tail.split(':') : [];
  const zeros = tail === undefined ? 0 : 8 - before.length - after.length;
  const groups = [...before, ...Array<string>(Math.max(zeros, 0)).fill('0'), ...after];
  return `${groups
    .slice(0, bits / 16)
    .map((g) => parseInt(g, 16).toString(16))
    .join(':')}::/${bits}`;
}

/** Whether an address is this machine's own: whoever connects from it is a program here. */
export const isLoopbackAddress = (ip: string): boolean =>
  /^(::1|(::ffff:)?127(\.\d+){3})$/i.test(ip);
