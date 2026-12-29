// The row's line of what the chat is still waiting for: a wake, watches, sub-agents, an open goal.

import type { JSX } from 'react';
import { Bot, Clock, Eye, Target } from 'lucide-react';
import { inFlightParts, pendingWork, type InFlightPartKind } from '@patch/wire';
import type { ChatRow } from '@patch/client';

const ICON: Record<InFlightPartKind, typeof Clock> = {
  wake: Clock,
  watches: Eye,
  agents: Bot,
  goal: Target,
};

export function PendingLine({ row }: { row: ChatRow }): JSX.Element | null {
  const parts = inFlightParts(pendingWork(row));
  if (parts.length === 0) return null;
  return (
    <span className="pending-line" data-testid={`row-pending-${row.chatId}`}>
      {parts.map((p) => {
        const Icon = ICON[p.kind];
        return (
          <span key={p.kind} className={`pending-part is-${p.kind}`}>
            <Icon size={12} aria-hidden />
            {p.text}
          </span>
        );
      })}
    </span>
  );
}
