// The rows of the Snooze sheet: Until done, the times, Pick a time….

import { Fragment, type JSX } from 'react';
import { chooseSnooze, useSnoozeChoices, type ChatRow } from '@patch/client';

export function SnoozeList({
  row,
  onPick,
  onGoal,
  onCustom,
}: {
  /** The chat when the sheet is for one; "Until done" on it may need a goal first. */
  row: ChatRow | null;
  onPick: (until: number) => void;
  onGoal: () => void;
  onCustom: () => void;
}): JSX.Element {
  const choices = useSnoozeChoices();

  return (
    <div className="snooze-list">
      {choices.map((c, i) => (
        <Fragment key={c.id}>
          <button
            type="button"
            className="snooze-row"
            data-testid={`snooze-sheet-preset-${c.id}`}
            onClick={() => chooseSnooze(c.id, row, { onPick, onGoal })}
          >
            <span>{c.label}</span>
            <span className="snooze-row-at">{c.detail}</span>
          </button>
          {i === 0 ? <div className="snooze-sep" /> : null}
        </Fragment>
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
