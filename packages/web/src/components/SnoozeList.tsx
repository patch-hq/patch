// The rows of the Snooze sheet: Until done, the times, Pick a time….

import { Fragment, type JSX } from 'react';
import { SNOOZE_UNTIL_COMPLETE, needsGoal, type SnoozeChoice } from '@patch/wire';
import { chosenNow, useSnoozeChoices } from '../lib/snoozePresets.js';
import type { ChatRow } from '../stores/types.js';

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

  function choose(id: SnoozeChoice['id']): void {
    const fresh = chosenNow(id);
    if (!fresh) return;
    if (fresh.until === SNOOZE_UNTIL_COMPLETE && row && needsGoal(row)) onGoal();
    else onPick(fresh.until);
  }

  return (
    <div className="snooze-list">
      {choices.map((c, i) => (
        <Fragment key={c.id}>
          <button
            type="button"
            className="snooze-row"
            data-testid={`snooze-sheet-preset-${c.id}`}
            onClick={() => choose(c.id)}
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
