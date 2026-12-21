// The one banner a chat shows when its host is away (spec/14 § Main chat panel).
// It reads the server's status for this chat and nothing else: presence says
// which hosts are connected, never what a chat is doing.

import type { JSX } from 'react';
import { hostBanner } from '@patch/wire';
import { Banner } from './Banner.js';
import { formatClock } from '../lib/formatDateTime.js';
import { type ChatRow } from '@patch/client';

export function ChatHostBanner({ row }: { row: ChatRow }): JSX.Element | null {
  const banner = hostBanner(row.chatStatus, formatClock);
  if (!banner) return null;
  const updating = banner.kind === 'updating';
  return (
    <Banner tone={updating ? 'info' : 'warn'} className="banner-chat" testId="host-banner">
      <b>{banner.title}</b> {banner.detail}
    </Banner>
  );
}
