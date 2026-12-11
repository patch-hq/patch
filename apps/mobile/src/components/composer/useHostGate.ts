// Two gates (spec/12 § Host-offline UX): text and send stay usable whenever the
// host or the link is down — the turn is stored and delivered on reconnect.
// Attach and voice need the host (a file is stored on the box, audio is
// real-time), so they gate on `disabled`.

import { hostControlDisabledReason, hostControlsDisabled } from '../../lib/connection';
import { usePresenceStore } from '../../stores/presenceStore';

export function useHostGate() {
  const conn = usePresenceStore((s) => s.connection);
  const daemon = usePresenceStore((s) => s.daemon);
  const disabledReason = hostControlDisabledReason(conn, daemon);
  const linkDown = conn !== 'connected';
  return {
    daemon,
    linkDown,
    linkReason: linkDown ? disabledReason : null,
    disabled: hostControlsDisabled(conn, daemon),
    disabledReason,
  };
}
