// The one banner a chat shows when its host is away (spec/14 § Main chat panel).
// It reads the server's status for this chat and nothing else: presence says
// which hosts are connected, never what a chat is doing.

import type { JSX } from 'react';
import { RefreshCw, Unplug } from 'lucide-react';
import { hostBanner } from '@patch/wire';
import { formatClock } from '../lib/formatDateTime.js';
import { useHostName } from '../lib/hostLabel.js';
import type { ChatRow } from '../stores/types.js';

export function ChatHostBanner({ row }: { row: ChatRow }): JSX.Element | null {
  const hostName = useHostName(row.hostId);
  const banner = hostBanner(row.chatStatus, hostName, formatClock);
  if (!banner) return null;
  const updating = banner.kind === 'updating';
  return (
    <div
      className={`host-banner ${updating ? 'updating' : 'offline'}`}
      data-testid="host-banner"
      role="status"
    >
      <span className="hb-icon">
        {updating ? <RefreshCw size={14} aria-hidden /> : <Unplug size={14} aria-hidden />}
      </span>
      <span className="hb-text">{banner.title}</span>
      <span className="hb-sub">{banner.detail}</span>
    </div>
  );
}
