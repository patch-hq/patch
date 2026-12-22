// Pure derivations for the connection / daemon-presence UI (spec/12
// § Surface connection state model, § Daemon-offline UX; spec/15 § Offline /
// error states). Kept standalone + pure so the state model is unit-testable
// without a React Native renderer; the components read from here so the two
// failure modes (WS-down vs daemon-down) never silently collapse into one.

import type { ConnectionState, HostLinkState } from '@patch/client';

// Controls that require the host (composer send, voice note/call, new-chat
// spawn) are disabled unless the WS is connected AND the host is online.
export function hostControlsDisabled(conn: ConnectionState, daemon: HostLinkState): boolean {
  return conn !== 'connected' || daemon !== 'online';
}

// A self-explaining reason for why a daemon-dependent control is disabled —
// never a dead button, never a silent no-op (NO FALLBACK). Returns null when
// the control is enabled. When the WS itself is down the reason names the
// connection; when the WS is up but the host is down the reason names the
// host as the cause.
export function hostControlDisabledReason(
  conn: ConnectionState,
  daemon: HostLinkState,
): string | null {
  if (conn === 'connecting') return 'Connecting…';
  if (conn === 'reconnecting' || conn === 'offline') return 'Needs a connection';
  if (conn === 'unauthenticated') return 'Signed out — link this device again.';
  // WS connected — the only remaining blocker is the host.
  if (daemon === 'offline') return 'Host offline — paused until your host reconnects.';
  if (daemon === 'unknown') return 'Connecting to host…';
  return null;
}
