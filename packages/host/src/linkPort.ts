import type { WireEvent } from '@patch/wire';

/** The host's side of the server link, as the services and clients that talk upstream see it. */
export interface LinkPort {
  /** Send through the host's event path (folder refresh, delegate gate, voice observers). */
  emit: (event: WireEvent) => void;
  /** Send straight to the server link. */
  send: (event: WireEvent) => void;
  isLinkOnline: () => boolean;
}
