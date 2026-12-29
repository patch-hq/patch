import type { JSX } from 'react';
import { approvedTooLate, notApprovedWord, type ChatEventEntry } from '@patch/client';

/** How an answered approval ended. */
export function PermissionOutcome({
  entry,
  run = null,
}: {
  entry: ChatEventEntry;
  /** Where the approved call has got to, when the card can follow it. */
  run?: 'running' | 'done' | 'failed' | null;
}): JSX.Element {
  const approved = entry.permissionResolved === 'approve';
  return (
    <p
      className="permission-outcome"
      data-testid="permission-outcome"
      data-state={approved && !entry.permissionCancelled ? 'ok' : undefined}
    >
      {!approved
        ? notApprovedWord(entry)
        : entry.permissionCancelled
          ? approvedTooLate(entry)
          : run === null
            ? 'Approved'
            : `Approved · ${run}`}
    </p>
  );
}
