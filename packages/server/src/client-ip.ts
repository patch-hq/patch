// The requester's address, worked out one way for the sign-in prompt, the geo
// lookup, the logs and the rate limits.
//
// Production sits behind cloudflared + Caddy, so the socket peer is loopback and
// the real client is in Cf-Connecting-Ip (Cloudflare overwrites it at the edge).
// That header is believed only when the peer is loopback; from any other peer it
// is client-supplied, as is X-Forwarded-For, which is never read.

import { isIP } from 'node:net';
import type { FastifyRequest } from 'fastify';

export function isLoopbackAddress(ip: string): boolean {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1] ?? ip;
  return isIP(v4) === 4 ? v4.startsWith('127.') : v4 === '::1';
}

export function clientIp(req: Pick<FastifyRequest, 'headers' | 'socket'>): string {
  const peer = req.socket.remoteAddress;
  if (!peer) throw new Error('request has no socket address');
  if (!isLoopbackAddress(peer)) return peer;
  const raw = req.headers['cf-connecting-ip'];
  const cf = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  return cf && isIP(cf) !== 0 ? cf : peer;
}
