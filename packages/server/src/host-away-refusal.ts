// The one place a refusal because a host is away is worded (spec/12 § Host-offline UX): the host's
// label with updating or offline, read from the same away state its chats read.

import { hostAwayPhrase } from '@patch/wire';
import type { ChatState } from './chat-state.js';
import type { Registry } from './registry.js';

/** The body of every refusal because a host is away, REST or frame. `host_offline` is the code clients know. */
export interface HostAwayRefusal {
  error: 'host_offline';
  message: string;
  hostId: string;
}

export type RefuseAway = (hostId: string) => HostAwayRefusal;

export function makeRefuseAway(
  registry: Pick<Registry, 'hostLabel'>,
  chatState: Pick<ChatState, 'hostAwayKind'>,
): RefuseAway {
  return (hostId) => ({
    error: 'host_offline',
    message: hostAwayPhrase(registry.hostLabel(hostId), chatState.hostAwayKind(hostId)),
    hostId,
  });
}
