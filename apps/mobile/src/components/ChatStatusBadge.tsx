// The badge for a chat row (mirrors packages/web/src/components/ChatStatusBadge.tsx).

import React from 'react';
import { deriveBadge } from '@patch/wire';
import type { ChatRow } from '../stores/types';
import { StatusBadge } from './StatusBadge';

export function ChatStatusBadge({ row }: { row: ChatRow }): React.ReactElement {
  return <StatusBadge badge={deriveBadge(row)} />;
}
