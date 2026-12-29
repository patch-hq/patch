#!/usr/bin/env node
// `patch-relay` — run a relay (spec/10 § Relay). It listens on PORT (default 8787)
// and keeps no state. Put TLS in front of it (Caddy: `reverse_proxy 127.0.0.1:8787`),
// name in PATCH_TRUSTED_PROXY the header that proxy writes the caller's address in
// (Caddy: `x-forwarded-for`), and give people the `wss://` address.

import { createRelayServer, TRUSTED_PROXIES } from './server.js';

const port = Number(process.env['PORT'] ?? '8787');
if (!Number.isInteger(port) || port <= 0) {
  console.error(`patch-relay: invalid PORT ${process.env['PORT']}`);
  process.exit(1);
}

const named = process.env['PATCH_TRUSTED_PROXY'];
const trustedProxy = TRUSTED_PROXIES.find((header) => header === named);
if (named && !trustedProxy) {
  console.error(`patch-relay: PATCH_TRUSTED_PROXY must be one of ${TRUSTED_PROXIES.join(', ')}`);
  process.exit(1);
}
if (!trustedProxy) {
  console.warn(
    'patch-relay: PATCH_TRUSTED_PROXY is not set, so callers behind a proxy share one set of limits, and a server cannot tell one device that keeps reconnecting from many',
  );
}

const relay = await createRelayServer({
  port,
  ...(trustedProxy ? { trustedProxy } : {}),
  host: process.env['HOST'] ?? '0.0.0.0',
  ...(process.env['MAX_CLIENTS_PER_CHANNEL']
    ? { maxClientsPerChannel: Number(process.env['MAX_CLIENTS_PER_CHANNEL']) }
    : {}),
});
console.log(`patch-relay listening on :${relay.port}`);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void relay.close().then(() => process.exit(0)));
}
