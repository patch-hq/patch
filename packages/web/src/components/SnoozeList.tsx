// The rows of the Snooze sheet: the times, Pick a time….

import type { JSX } from 'react';
import { chooseSnooze, useSnoozeChoices } from '@patch/client';

export function SnoozeList({
  onPick,
  onCustom,
}: {
  onPick: (until: number) => void;
  onCustom: () => void;
}): JSX.Element {
  const choices = useSnoozeChoices();

  return (
    <div className="snooze-list">
      {choices.map((c) => (
        <button
          key={c.id}
          type="button"
          className="snooze-row"
          data-testid={`snooze-sheet-preset-${c.id}`}
          onClick={() => chooseSnooze(c.id, onPick)}
        >
          <span>{c.label}</span>
          <span className="snooze-row-at">{c.detail}</span>
        </button>
      ))}
      <button
        type="button"
        className="snooze-row"
        data-testid="snooze-sheet-preset-custom"
        onClick={onCustom}
      >
        <span>Pick a time…</span>
      </button>
      <div className="snooze-rule">Snoozed chats run in the background</div>
    </div>
  );
}
