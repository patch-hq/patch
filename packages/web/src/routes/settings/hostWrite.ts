// Sending a change to one host, shared by every Settings page.
//
// A host-scoped edit goes over the live socket to the named host and is
// never patched locally: the row settles when that host answers with a fresh
// report, so what is shown is always what the host holds. The server
// BUFFERS surface→host frames while a host is down and flushes them on its
// next connect, so an edit aimed at an offline host is refused here, naming
// it, rather than appearing to do nothing and applying hours later (NO
// FALLBACK).

import { useEffect, useRef, useState } from 'react';
import type { HostSettingsEvent, WireEvent } from '@patch/wire';
import { getActiveWs } from '../../api/ws.js';
import { usePresenceStore, type HostPresence } from '../../stores/presenceStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { hostLabel } from './hostScope.js';
import { errorCopy } from '@patch/wire';

/** "4s ago" / "3m ago" for a host's last heartbeat; "never" when it has none. */
export function agoLabel(at: number | null): string {
  if (at === null) return 'never';
  const secs = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (secs < 60) return `${secs}s ago`;
  // Pick the unit from the ROUNDED count, so 59m40s reads "1h ago", not "60m ago".
  if (Math.round(secs / 60) < 60) return `${Math.round(secs / 60)}m ago`;
  if (Math.round(secs / 3600) < 24) return `${Math.round(secs / 3600)}h ago`;
  return `${Math.round(secs / 86_400)}d ago`;
}

/**
 * Send one frame to a host, or refuse with a message naming which link is down.
 * Returns whether it was sent.
 */
export function sendToHost(host: HostPresence, event: WireEvent): boolean {
  const pushError = useUiStore.getState().pushError;
  const ws = getActiveWs();
  const { connection } = usePresenceStore.getState();
  const name = hostLabel(host);
  if (!ws || connection !== 'connected') {
    pushError(errorCopy.title('notConnected'), {
      detail: `No link to the server (${connection}); nothing was sent to ${name}`,
    });
    return false;
  }
  if (!host.online) {
    pushError(errorCopy.title('hostOffline'), { detail: name });
    return false;
  }
  try {
    ws.send(event);
    return true;
  } catch (e) {
    pushError(errorCopy.failed('send'), { detail: (e as Error).message });
    return false;
  }
}

/**
 * Ask every online host that carries this backend to read its accounts' usage
 * from the provider now, past the per-account floor. Returns how many hosts
 * were asked; none online is reported, not hidden.
 */
export function refreshUsageOnHosts(backendId: string): number {
  const { hosts } = usePresenceStore.getState();
  const targets = Object.values(hosts).filter((h) => h.online && h.accounts[backendId] != null);
  if (targets.length === 0) {
    useUiStore
      .getState()
      .pushError(errorCopy.title('noHostOnline'), { detail: 'No online host has this account' });
    return 0;
  }
  let sent = 0;
  for (const host of targets) {
    if (sendToHost(host, { type: 'host.backend_usage_refresh', hostId: host.hostId, backendId })) {
      sent += 1;
    }
  }
  return sent;
}

/** `host.settings` with just the fields given. */
export function sendHostSettings(
  host: HostPresence,
  patch: Omit<HostSettingsEvent, 'type' | 'hostId'>,
): boolean {
  return sendToHost(host, { type: 'host.settings', hostId: host.hostId, ...patch });
}

/**
 * The Settings → Hosts / Updates "Update" button, shared so both pages give
 * the same feedback (there were two independent copies with none at all).
 *
 * Applying is a download, verify, install and restart — several seconds with
 * nothing to show for it, so a click that looked like it had done nothing was
 * followed by another (the host has its own guard against the resulting
 * double-run, but a click that visibly lands never needs it). `updating`
 * clears three ways, all real signals rather than a guessed duration: success
 * drops `updateAvailable` and the button unmounts with it; a refusal —
 * synchronous ("offline") or the host's async `chat.error` — names this
 * host in a `pushError` toast; and a reconnect gives a host whose
 * update never announced either outcome (no host left to send one) another
 * go once it is seen again.
 */
export function useHostUpdate(host: HostPresence): { updating: boolean; apply: () => void } {
  const pushError = useUiStore((s) => s.pushError);
  const errors = useUiStore((s) => s.errors);
  const [updating, setUpdating] = useState(false);
  useEffect(() => {
    if (updating && errors.some((e) => (e.detail ?? '').includes(host.hostId))) setUpdating(false);
  }, [errors, updating, host.hostId]);
  const wasOffline = useRef(!host.online);
  useEffect(() => {
    if (host.online && wasOffline.current) setUpdating(false);
    wasOffline.current = !host.online;
  }, [host.online]);
  function apply(): void {
    if (!host.online) {
      pushError(errorCopy.title('hostOffline'), { detail: hostLabel(host) });
      return;
    }
    setUpdating(true);
    const sent = sendToHost(host, { type: 'host.update', hostId: host.hostId });
    if (!sent) setUpdating(false);
  }
  return { updating, apply };
}
