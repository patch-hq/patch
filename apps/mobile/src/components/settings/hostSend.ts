// Sending a host-scoped edit from Settings (spec/03 § Host events).
//
// Every edit here is addressed to ONE host, and the server BUFFERS
// surface→host frames while that host is down, flushing them when it
// next connects — so a send to an offline host would look like nothing
// happened and then apply whenever it reappears. Refuse up front instead,
// naming which link is down, and report a send that throws. Nothing is ever
// silently dropped (NO FALLBACK).

import { usePresenceStore, hostNameOf } from '@patch/client';
import type { FailedVerb, HostSettingsEvent, WireEvent } from '@patch/wire';
import { getWs } from '../../api/ws';
// Moved to lib/agoLabel.ts (also used by the Jobs tab's last-fired column,
// spec/15 § Jobs screen); re-exported here so this file's existing import
// path keeps working.
import { agoLabel } from '../../lib/agoLabel';
import { reportFailure } from '../../lib/dialogs';

export { agoLabel };

/** The name a host goes by on screen: its reported name, else its id. */
export function hostLabel(hostId: string): string {
  return hostNameOf(usePresenceStore.getState().hosts[hostId], hostId);
}

/**
 * Send `event` to `hostId`, or say why not. `what` names the action in the
 * failure ("Rename failed"). Returns whether the frame went out.
 */
export function sendToHost(hostId: string, event: WireEvent, what: FailedVerb): boolean {
  const { connection, hosts } = usePresenceStore.getState();
  const label = hostLabel(hostId);
  if (connection !== 'connected') {
    reportFailure(
      what,
      `This phone has no link to the server (${connection}), so nothing was sent to ${label}.`,
    );
    return false;
  }
  const host = hosts[hostId];
  if (!host?.online) {
    reportFailure(
      what,
      `${label} is offline (last seen ${agoLabel(host?.lastSeenAt ?? null)}), so nothing was sent.`,
    );
    return false;
  }
  try {
    getWs().send(event);
    return true;
  } catch (e) {
    reportFailure(what, e);
    return false;
  }
}

/** The body of a `host.settings` frame, minus its envelope. */
type HostSettingsPatch = Omit<HostSettingsEvent, 'type' | 'hostId'>;

/** Write one or more per-host settings (`host.settings`), as web does. */
export function sendHostSettings(
  hostId: string,
  patch: HostSettingsPatch,
  what: FailedVerb = 'save settings',
): boolean {
  return sendToHost(hostId, { type: 'host.settings', hostId, ...patch }, what);
}
