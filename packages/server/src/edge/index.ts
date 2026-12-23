// The server's edge: what runs on every request and socket before anything
// authenticates it. It decides who the network caller is (`req.peer`), holds
// that caller to the limits in limits.ts, and owns the rate limiter every
// route's `config.rateLimit` counts in.

import type { FastifyInstance } from 'fastify';
import rateLimitPlugin from '@fastify/rate-limit';
import {
  limitKey,
  peerOf,
  RELAY_DEVICE_HEADER,
  RELAY_MARKER,
  type Peer,
  type TrustedProxy,
} from './peer.js';
import { refuseOversizedFrames } from './frames.js';
import { RATE_LIMIT_KEYS, SOCKETS_PER_ADDRESS, UPGRADES_PER_MINUTE } from './limits.js';
import type { TrustedProxySetting } from './trusted-proxy.js';

export * from './limits.js';
export {
  callerKey,
  limitKey,
  peerIsHere,
  peerOf,
  RELAY_DEVICE_HEADER,
  RELAY_MARKER,
  TRUSTED_PROXIES,
} from './peer.js';
export { onSignIn, signedIn } from './sign-in.js';
export type { Peer, TrustedProxy } from './peer.js';
export { allowFrames, CLOSE_FRAME_TOO_BIG } from './frames.js';
export { loadTrustedProxy, type TrustedProxySetting } from './trusted-proxy.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** The network peer, decided by the edge before authentication. */
    peer: Peer;
  }
}

/** Requires @fastify/websocket to be registered on `app` already. */
export async function registerEdge(
  app: FastifyInstance,
  setting: TrustedProxySetting = {},
): Promise<void> {
  const trustedProxy: TrustedProxy = setting.trustedProxy ?? 'none';
  if (setting.adoptedFrom) {
    app.log.warn(
      { proxy: setting.adoptedFrom, trustedProxy },
      'edge: found the installer-managed Caddy in front of this server and recorded PATCH_TRUSTED_PROXY=x-forwarded-for in the data directory, so each caller is known by its own address',
    );
  }
  let unsetProxyReported = setting.trustedProxy !== undefined;
  const sockets = new Map<string, number>();

  app.decorateRequest('peer');
  app.addHook('onRequest', async (req, reply) => {
    const peer = peerOf(req.socket.remoteAddress, req.headers, trustedProxy);
    // Nothing past here may mistake a caller's copy of the marker for the tunnel's.
    delete req.headers[RELAY_MARKER.name];
    delete req.headers[RELAY_DEVICE_HEADER];
    req.peer = peer;
    if (peer.kind === 'proxy' && !unsetProxyReported) {
      unsetProxyReported = true;
      app.log.error(
        { address: peer.address },
        'edge: a request arrived through a proxy on this machine, but PATCH_TRUSTED_PROXY is not set, so every proxied caller shares one address and one set of limits. Set PATCH_TRUSTED_PROXY to x-forwarded-for or cf-connecting-ip (the header your proxy writes), or to none to keep this and silence the message',
      );
    }
    if (!req.ws) return;
    const key = limitKey(peer);
    const open = sockets.get(key) ?? 0;
    if (open >= SOCKETS_PER_ADDRESS) {
      req.log.warn({ address: peer.address, open }, 'edge: refused a socket, address at its cap');
      return reply.code(429).send({
        error: `too many connections: ${peer.address} already holds ${SOCKETS_PER_ADDRESS} open sockets`,
      });
    }
    sockets.set(key, open + 1);
    req.raw.socket.once('close', () => {
      const left = (sockets.get(key) ?? 1) - 1;
      if (left === 0) sockets.delete(key);
      else sockets.set(key, left);
    });
  });

  app.websocketServer.on('connection', refuseOversizedFrames);

  // Before the limiter's own onRoute hook, which reads what this one sets.
  app.addHook('onRoute', (route) => {
    if (!route.websocket) return;
    route.config = {
      ...route.config,
      rateLimit: { max: UPGRADES_PER_MINUTE, timeWindow: '1 minute', groupId: 'ws-upgrade' },
    };
  });
  await app.register(rateLimitPlugin, {
    global: false,
    cache: RATE_LIMIT_KEYS,
    keyGenerator: (req) => limitKey(req.peer),
  });
}
