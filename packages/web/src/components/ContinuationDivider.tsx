// Where a thread of linked chats hands on (spec/04 § Provider switches,
// § Moving to another host; spec/05 § Capabilities and provider switches).
//
// A provider switch or a move starts a new chat linked to the old one. The two
// read as one continuing thread: the newer chat opens with a divider naming
// the chat it continues and what changed (the providers' models, or the hosts),
// and the older one ends with a divider naming the chat that continues it. Each
// divider links to the other chat.

import type { JSX } from 'react';
import { OpenableLink } from './OpenableLink.js';
import {
  type ChatRow,
  continuationChange,
  hostNameOf,
  useChatStore,
  usePresenceStore,
} from '@patch/client';

export function ContinuationDivider({
  row,
  edge,
}: {
  row: ChatRow;
  /** `start`: this chat continues another. `end`: another chat continues this one. */
  edge: 'start' | 'end';
}): JSX.Element | null {
  const otherId = edge === 'start' ? row.continuedFrom : row.continuedIn;
  const other = useChatStore((s) => (otherId !== undefined ? s.chats[otherId] : undefined));
  const hosts = usePresenceStore((s) => s.hosts);
  if (otherId === undefined) return null;
  const hostName = (hostId: string): string => hostNameOf(hosts[hostId], hostId);
  const change =
    edge === 'start'
      ? continuationChange(other, row, hostName)
      : continuationChange(row, other, hostName);
  const title = other?.name ?? 'New chat';
  return (
    <div className="mode-change" data-testid={`continuation-${edge}`}>
      <span className="mode-change-label">
        {edge === 'start' ? 'Continued from ' : 'Continued in '}
        <OpenableLink
          opens={{ kind: 'chat', chatId: otherId }}
          data-testid={`continuation-${edge}-link`}
        >
          {title}
        </OpenableLink>
        {change !== null ? ` · ${change}` : ''}
      </span>
    </div>
  );
}
