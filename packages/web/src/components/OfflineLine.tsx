import type { JSX } from 'react';
import { lastSeenPhrase } from '@patch/wire';
import { useChatStore, useQueueStats, useStatusLine } from '@patch/client';
import { openPath } from '../lib/open.js';
import { formatClock } from '../lib/formatDateTime.js';
import { Banner, type BannerTone } from './Banner.js';

const TONE: Record<string, BannerTone> = { updating: 'info', 'host-offline': 'warn' };

/** The one status line (spec/12 § Offline): the link, or the focused chat's host, and how much is waiting to go. */
export function OfflineLine({ chatId }: { chatId: string | null }): JSX.Element | null {
  const chatStatus = useChatStore((s) =>
    chatId === null ? undefined : s.chats[chatId]?.chatStatus,
  );
  const line = useStatusLine(chatStatus);
  const { waiting } = useQueueStats();
  if (line === null) return null;
  return (
    <Banner
      tone={TONE[line.kind] ?? 'muted'}
      className="banner-shell"
      testId="offline-line"
      data-kind={line.kind}
      actions={waiting > 0 ? <span>{waiting} waiting to send</span> : false}
    >
      {line.kind === 'cant-reach' ? (
        <a
          href="/settings/server"
          data-testid="offline-diagnose"
          onClick={(e) => {
            e.preventDefault();
            openPath('/settings/server');
          }}
        >
          {line.text}
        </a>
      ) : line.kind === 'host-offline' ? (
        `${line.text}. ${lastSeenPhrase(formatClock(line.lastSeenAt))}`
      ) : (
        line.text
      )}
    </Banner>
  );
}
