import type { JSX } from 'react';
import { ChevronLeft } from 'lucide-react';
import { connectionSummary, hostsDown } from '../../lib/connectionSummary.js';
import { getDesktopBridge } from '../../lib/desktopBridge.js';
import { openRef } from '../../lib/open.js';
import { shortcutTitle, useActionGlyphs } from '../../lib/shortcuts.js';
import { usePresenceStore } from '../../stores/presenceStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { DevSourceBadge } from '../DevSourceBadge.js';
import { NotificationBell } from '../NotificationBell.js';

// The wordmark and its status light read as one mark (spec/14 § Sidebar §1).
// Green means connected AND a daemon reachable: a live socket with every host
// offline is not "connected" (spec/12 § Surface connection state model).
export function SidebarBrandRow({ standalone }: { standalone: boolean }): JSX.Element {
  const collapseGlyphs = useActionGlyphs('toggleSidebar');
  const setSidebarCollapsed = useUiStore((s) => s.setSidebarCollapsed);
  const connection = usePresenceStore((s) => s.connection);
  const hostOnline = usePresenceStore((s) => s.hostOnline);
  const hostStates = usePresenceStore((s) => s.hosts);
  const connectedAndOnline = connection === 'connected' && hostOnline;
  // Amber when a host that has connected before is offline, even if another is up.
  const anyHostDown = connection === 'connected' && hostsDown(hostStates).length > 0;
  const openHosts = (): void => openRef({ kind: 'settings', page: 'hosts' });
  return (
    <header className="sb-brand">
      <span className="brand-row">
        <span className="brand-lockup">
          <span className="brand-mark">patch</span>
          <span
            className={`conn-dot ${connectedAndOnline ? '' : 'offline'}${anyHostDown ? ' host-down' : ''}`}
            role="button"
            tabIndex={0}
            onClick={openHosts}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') openHosts();
            }}
            aria-label={`connection: ${connection === 'connected' ? (hostOnline ? 'connected' : 'host-offline') : connection}`}
            title={connectionSummary(
              connection,
              hostStates,
              getDesktopBridge() ? 'app' : 'browser',
            )}
            data-tooltip-full
            data-testid="conn-dot"
          />
        </span>
        <DevSourceBadge />
      </span>
      <span className="sb-brand-right">
        <NotificationBell />
        {standalone ? null : (
          <button
            type="button"
            className="sidebar-collapse-btn"
            data-testid="sidebar-collapse"
            aria-label="Collapse sidebar"
            title={shortcutTitle('Collapse sidebar', collapseGlyphs)}
            onClick={() => setSidebarCollapsed(true)}
          >
            <ChevronLeft size={16} aria-hidden />
          </button>
        )}
      </span>
    </header>
  );
}
