// How the edge learns that a caller is no longer unproven. A device reached
// through the relay holds one of the channel's few places; the tunnel cannot
// read its credential, so whatever checks one says so here.

import type { Peer } from './peer.js';

type Listener = (device: string) => void;
const tunnels = new Set<Listener>();

/** A relay tunnel listens for its devices signing in; returns how to stop. */
export function onSignIn(listener: Listener): () => void {
  tunnels.add(listener);
  return () => void tunnels.delete(listener);
}

/** The caller behind `peer` showed a credential the server accepts. */
export function signedIn(peer: Peer | undefined): void {
  // No peer: the route is mounted without the edge, so nothing came through a tunnel.
  if (peer?.device === undefined) return;
  for (const tunnel of tunnels) tunnel(peer.device);
}
