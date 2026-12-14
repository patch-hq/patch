// SnoozeDivider — the permanent marks in a transcript where a snooze began
// ("Snoozed until Mon 09:00") and where the chat came back from it ("Returned
// from snooze 08:00 · time ran out · finished 03:52"; spec/04 § Snooze → Back,
// spec/14 § Snooze). They stay in history after the Back state clears.

import { useState, type JSX } from 'react';
import { Clock } from 'lucide-react';
import type { SnoozeRow } from '@patch/wire/rows';

export function SnoozeDivider({ row }: { row: SnoozeRow }): JSX.Element {
  const [open, setOpen] = useState(false);
  const { record } = row;
  const error =
    row.part === 'return' && record.outcome.kind === 'errored' ? record.outcome.error : undefined;
  return (
    <div className="snooze-divider-wrap" data-testid="snooze-divider-wrap">
      <div className="snooze-divider" data-testid="snooze-divider" role="separator">
        <span>
          <Clock size={13} aria-hidden />
          {row.text}
          {error ? (
            <button
              type="button"
              className="snooze-divider-details"
              data-testid="snooze-error-toggle"
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
            >
              {open ? 'Hide details' : 'Details'}
            </button>
          ) : null}
        </span>
      </div>
      {error && open ? (
        <pre className="snooze-error-detail" data-testid="snooze-error-detail">
          {error.code}: {error.message}
        </pre>
      ) : null}
    </div>
  );
}
