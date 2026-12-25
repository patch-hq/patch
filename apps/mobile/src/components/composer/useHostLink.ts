import { hostLinkState, useLinkDown, usePresenceStore } from '@patch/client';

/**
 * Text, Send and dictation stay usable whatever the link: a message sent while
 * the host is offline is queued and delivered on reconnect, and a dictation is
 * recorded to the device and read when the link is back (spec/07, spec/12).
 */
export function useHostLink() {
  const daemon = usePresenceStore(hostLinkState);
  const linkDown = useLinkDown();
  return {
    daemon,
    linkDown,
  };
}

export type HostLink = ReturnType<typeof useHostLink>;
