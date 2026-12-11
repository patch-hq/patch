import { hostControlDisabledReason, hostControlsDisabled } from '../../lib/connection';
import { usePresenceStore } from '../../stores/presenceStore';

/**
 * Two gates (spec/12 § Daemon-offline UX). Text and Send stay usable whenever
 * the socket is up: a message sent while the host is offline is queued and
 * delivered on reconnect. Attach and voice need the host itself, since a file
 * must be stored on the box and audio cannot be queued.
 */
export function useHostLink() {
  const conn = usePresenceStore((s) => s.connection);
  const daemon = usePresenceStore((s) => s.daemon);
  const reason = hostControlDisabledReason(conn, daemon);
  return {
    daemon,
    linkDown: conn !== 'connected',
    linkReason: conn !== 'connected' ? reason : null,
    hostDisabled: hostControlsDisabled(conn, daemon),
    hostReason: reason,
  };
}

export type HostLink = ReturnType<typeof useHostLink>;
