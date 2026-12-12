import type { JSX } from 'react';
import { PanelLeftClose, Search } from 'lucide-react';
import { connectionSummary, hostsDown } from '../../lib/connectionSummary.js';
import { getDesktopBridge } from '../../lib/desktopBridge.js';
import { openRef } from '../../lib/open.js';
import { shortcutLabel, shortcutTitle, useActionGlyphs } from '../../lib/shortcuts.js';
import { usePresenceStore } from '../../stores/presenceStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { ChatSearchField } from '../search/ChatSearchField.js';
import { DevSourceBadge } from '../DevSourceBadge.js';
import { NavButtons } from '../NavButtons.js';
import { NotificationBell } from '../NotificationBell.js';

// The wordmark with its status light, and the sidebar's own controls. Open
// search takes the wordmark's place, so the rows below never move.
export function SidebarBrandRow({
  standalone,
  searchable,
}: {
  standalone: boolean;
  searchable: boolean;
}): JSX.Element {
  const collapseGlyphs = useActionGlyphs('toggleSidebar');
  const searchGlyphs = useActionGlyphs('search');
  const setSidebarCollapsed = useUiStore((s) => s.setSidebarCollapsed);
  const searching = useUiStore((s) => s.searchOpen) && searchable;
  const openSearch = useUiStore((s) => s.openSearch);
  return (
    <header className="sb-brand">
      {searching ? <ChatSearchField /> : <BrandLockup />}
      <span className="sb-brand-right">
        {searchable && !searching ? (
          <button
            type="button"
            className="sidebar-collapse-btn"
            data-testid="sb-search-open"
            aria-label="Search chats"
            title={`Search chats (${shortcutLabel(searchGlyphs)})`}
            onClick={openSearch}
          >
            <Search size={16} aria-hidden />
          </button>
        ) : null}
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
            <PanelLeftClose size={16} aria-hidden />
          </button>
        )}
        {searching ? null : <NavButtons />}
      </span>
    </header>
  );
}

// Wordmark and status light read as one mark (spec/14 § Sidebar §1). Green
// means connected AND a daemon reachable: a live socket with every host offline
// is not "connected" (spec/12 § Surface connection state model).
function BrandLockup(): JSX.Element {
  const connection = usePresenceStore((s) => s.connection);
  const hostOnline = usePresenceStore((s) => s.hostOnline);
  const hostStates = usePresenceStore((s) => s.hosts);
  const connectedAndOnline = connection === 'connected' && hostOnline;
  // Amber when a host that has connected before is offline, even if another is up.
  const anyHostDown = connection === 'connected' && hostsDown(hostStates).length > 0;
  const openHosts = (): void => openRef({ kind: 'settings', page: 'hosts' });
  return (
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
          title={connectionSummary(connection, hostStates, getDesktopBridge() ? 'app' : 'browser')}
          data-tooltip-full
          data-testid="conn-dot"
        />
      </span>
      <DevSourceBadge />
    </span>
  );
}
