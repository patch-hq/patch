// The ingress gate for host-addressed requests (spec/03 § Host events,
// spec/04 § Spawn — "A spawn naming an unregistered host is an error").
//
// Every route and every surface frame that carries a `hostId` names ONE
// host. The id is checked against the account's registered hosts HERE,
// at the ingress, and a name that is not among them is refused with the
// offending value in the body. It is deliberately not left to the routing
// layer: with a single host attached, "route to the named host" and "route
// to whatever is connected" are indistinguishable, so a missing check looks
// correct right up until a second host exists and the work silently runs on
// the wrong filesystem.
//
// NO FALLBACK: never coerced to the only/attached host, never dropped
// silently.

import { SPECIAL_THREAD_IDS } from '@patch/wire';
import type { ChatState } from './chat-state.js';
import type { Registry } from './registry.js';

/** The body a refused host-addressed request gets back. */
export interface UnregisteredHostError {
  error: 'unknown_host';
  message: string;
  hostId: string;
  /** The hosts that ARE registered, so a surface can say what to pick. */
  knownHosts: string[];
}

/**
 * `null` when `hostId` names a registered host; otherwise the 404 body
 * naming the offending value.
 */
export function checkRegisteredHost(
  registry: Registry,
  hostId: string,
): UnregisteredHostError | null {
  if (registry.isRegisteredHost(hostId)) return null;
  const knownHosts = registry.registeredHostIds();
  return {
    error: 'unknown_host',
    message: `no host registered with hostId: ${hostId}`,
    hostId,
    knownHosts,
  };
}

/** HTTP status for an unregistered host — the named resource does not exist. */
export const UNKNOWN_HOST_STATUS = 404;

/** Why `hostId` cannot be removed: the Manager lives on it and other hosts remain. Null when it can go. */
export async function removalRefusal(
  deps: { registry: Registry; chatState: Pick<ChatState, 'open'> },
  hostId: string,
): Promise<string | null> {
  const home = (await deps.chatState.open(SPECIAL_THREAD_IDS.manager))?.hostId;
  if (home !== hostId || deps.registry.registeredHostIds().length <= 1) return null;
  return `${deps.registry.hostLabel(hostId)} is where the Manager lives. Move the Manager to another host before removing it.`;
}
