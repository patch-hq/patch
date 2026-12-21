import type { ConnectionState } from '../stores/presenceStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useOutageStore } from '../stores/outageStore.js';
import { useAutoUpdateHosts } from './hostUpdates.js';

export interface ConnectionBannerInput {
  conn: ConnectionState;
  /** The link has been down in the foreground past the disconnect grace. */
  outageVisible: boolean;
  /** The outage has outlasted the server-lost threshold. */
  serverLost: boolean;
  restarting: { version: string | null } | null;
  /** Whether hosts update themselves, so a restart is into a new version. */
  autoUpdate: boolean;
}

/**
 * The amber banner's text, or null. The one definition of "unreachable": the link is `reconnecting`
 * (was up, dropped) or `offline` (a connect attempt failed), and has been down past the grace with
 * the app in the foreground. `connecting` never shows it, so there is no flash on load. A restart
 * notice skips the grace: it is announced, not an outage to wait out.
 */
export function connectionBanner(input: ConnectionBannerInput): string | null {
  const { conn, outageVisible, serverLost, restarting, autoUpdate } = input;
  if (restarting && conn !== 'connected') {
    return `Restarting${autoUpdate && restarting.version ? ` into ${restarting.version}` : ''}`;
  }
  if (!outageVisible) return null;
  if (conn !== 'reconnecting' && conn !== 'offline') return null;
  if (serverLost) return 'Server unreachable. Retrying';
  return conn === 'reconnecting' ? 'Reconnecting…' : 'Offline';
}

/** The banner both surfaces show, read from the connection, the outage grace and the update preference. */
export function useConnectionBanner(): { label: string; restarting: boolean } | null {
  const conn = usePresenceStore((s) => s.connection);
  const outageVisible = useOutageStore((s) => s.outageVisible);
  const serverLost = useOutageStore((s) => s.serverLost);
  const restarting = usePresenceStore((s) => s.restarting);
  const autoUpdate = useAutoUpdateHosts();
  const label = connectionBanner({ conn, outageVisible, serverLost, restarting, autoUpdate });
  return label === null ? null : { label, restarting: restarting !== null };
}
