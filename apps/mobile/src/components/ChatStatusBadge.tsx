// The badge for a chat row.

import React from 'react';
import { deriveBadge } from '@patch/wire';
import { type ChatRow } from '@patch/client';
import { StatusBadge } from './StatusBadge';

export function ChatStatusBadge({ row }: { row: ChatRow }): React.ReactElement {
  return <StatusBadge badge={deriveBadge(row)} />;
}
