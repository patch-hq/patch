// The server's edge: what runs on every request and socket before anything
// authenticates it. It decides who the network caller is (`req.peer`), holds
// that caller to the limits in limits.ts, and owns the rate limiter every
// route's `config.rateLimit` counts in.

import type { FastifyInstance } from 'fastify';
import rateLimitPlugin from '@fastify/rate-limit';
import {
  callerKey,
  peerOf,
  RELAY_DEVICE_HEADER,
  RELAY_MARKER,
  type Peer,
  type TrustedProxy,
} from './peer.js';
import { refuseOversizedFrames } from './frames.js';
import {
  RATE_LIMIT_KEYS,
  RELAYED_TOTAL_FACTOR,
  SOCKETS_PER_ADDRESS,
  UPGRADES_PER_MINUTE,
} from './limits.js';
import type { TrustedProxySetting } from './trusted-proxy.js';

export * from './limits.js';
export { callerKey, peerOf, RELAY_DEVICE_HEADER, RELAY_MARKER, TRUSTED_PROXIES } from './peer.js';
export { onSignIn, signedIn } from './sign-in.js';
export type { Peer, TrustedProxy } from './peer.js';
export { allowFrames, CLOSE_FRAME_TOO_BIG } from './frames.js';
export { loadTrustedProxy, type TrustedProxySetting } from './trusted-proxy.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** The network peer, decided by the edge before authentication. */
    peer: Peer;
  }
  interface FastifyContextConfig {
    /** The route bounds what all its callers do together, so the edge does not. */
    boundsOwnTotal?: true;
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
    const { remoteAddress, localAddress } = req.socket;
    const peer = peerOf(remoteAddress, req.headers, trustedProxy, localAddress);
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
    const key = callerKey(peer);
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
    keyGenerator: (req) => callerKey(req.peer),
  });

  // After the limiter's own onRoute hook, so what one device is refused does not count here.
  app.addHook('onRoute', (route) => {
    const limit = route.config?.rateLimit;
    if (!limit || route.config?.boundsOwnTotal) return;
    if (typeof limit.max !== 'number') throw new Error(`${route.url}: rate limit without a max`);
    const relayTotal = app.createRateLimit({
      ...limit,
      max: limit.max * RELAYED_TOTAL_FACTOR,
      keyGenerator: () => 'relay',
    });
    route.onRequest = [route.onRequest ?? []].flat().concat(async (req, reply) => {
      if (req.peer.kind !== 'relay' || req.peer.from !== undefined) return;
      const used = await relayTotal(req);
      if (used.isAllowed || !used.isExceeded) return;
      reply.header('retry-after', used.ttlInSeconds);
      const message = `Rate limit exceeded by relayed devices, retry in ${used.ttlInSeconds} seconds`;
      throw Object.assign(new Error(message), { statusCode: 429 });
    });
  });
}
