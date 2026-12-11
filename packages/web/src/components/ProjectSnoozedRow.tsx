// A project's snoozed chats as one plain row under it: "2 snoozed   back Thu 11:00".
// It opens the Snoozed view filtered to this project (spec/04 § Snooze).

import type { JSX } from 'react';
import { Clock } from 'lucide-react';
import { projectSnoozeLine } from '@patch/wire';
import { openRef } from '../lib/open.js';
import type { ChatRow } from '../stores/types.js';

export function ProjectSnoozedRow({
  folder,
  hostId,
  rows,
}: {
  folder: string;
  hostId: string;
  rows: ChatRow[];
}): JSX.Element | null {
  const line = projectSnoozeLine(rows);
  if (line === null) return null;
  return (
    <button
      type="button"
      className="sb-snoozed-row"
      data-testid={`folder-snoozed-${folder}`}
      onClick={() => openRef({ kind: 'lifecycle', section: 'snoozed', folder, host: hostId })}
    >
      <Clock size={14} aria-hidden />
      <span>{line.count}</span>
      <span className="sb-snoozed-row-back">{line.back}</span>
    </button>
  );
}
