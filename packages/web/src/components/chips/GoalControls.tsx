import type { JSX } from 'react';
import { GOAL_PAUSED_BY_STOP_TEXT, count, formatRunElapsed, goalStateWord } from '@patch/wire';
import { describeEvery, formatTokenCount } from '../../lib/goalFormat.js';
import { useNow } from '../../lib/useNow.js';
import type { ChatRow } from '../../stores/types.js';
import { writeGoal } from '../chatActions.js';

function stateNote(row: ChatRow, word: ReturnType<typeof goalStateWord>): string | null {
  const reason = row.goalProgress?.lastReason;
  if (word === 'Waiting')
    return `Waiting: ${reason ?? 'on someone else'}. Nothing is needed from you.`;
  if (word === 'Needs you') return `Needs you: ${reason ?? 'the agent is blocked'}.`;
  if (word !== 'Paused') return null;
  return row.status === 'archived'
    ? 'This chat is archived. Unarchive it to resume.'
    : GOAL_PAUSED_BY_STOP_TEXT;
}

/** What the goal's evaluator has to say, and the goal's own controls. */
export function GoalControls({
  row,
  onEdit,
  onDone,
}: {
  row: ChatRow;
  onEdit: () => void;
  /** The person says they have done what the goal was waiting on. Absent: no button. */
  onDone: (() => void) | undefined;
}): JSX.Element {
  const now = useNow(true);
  const progress = row.goalProgress;
  const word = goalStateWord(row);
  const note = stateNote(row, word);
  const queue = row.goalQueue ?? [];
  const remind = row.goalReminderEvery ?? null;
  const checkInEvery = row.goalCheckInEvery ?? null;
  const detail = [
    progress && progress.tokensSpent > 0
      ? `${formatTokenCount(progress.tokensSpent)} tokens`
      : null,
    progress?.lastVerdict === 'not_met' && progress.lastReason !== null
      ? `Not met: ${progress.lastReason}`
      : null,
    progress?.lastCheckIn
      ? `Check-in ${progress.lastCheckIn.status === 'on_track' ? 'on track' : 'off track'}: ${progress.lastCheckIn.reason}`
      : null,
  ].filter((d) => d !== null);
  return (
    <div className="goal-controls" data-testid="goal-controls">
      <div className="goal-controls-goal">{row.goal}</div>
      {note ? <div data-testid="goal-banner-note">{note}</div> : null}
      {progress ? (
        <div className="muted" data-testid="goal-banner-meta">
          {formatRunElapsed(progress.startedAt, now)} · {count(progress.turnsEvaluated, 'check')}
        </div>
      ) : null}
      {queue.length > 0 || remind !== null || checkInEvery !== null ? (
        <div className="muted" data-testid="goal-banner-plan">
          {queue.length > 0 && <span>Then: {queue.join(' → ')}. </span>}
          {remind !== null && <span>Reminds every {describeEvery(remind)}. </span>}
          {checkInEvery !== null && <span>Checks in every {describeEvery(checkInEvery)}.</span>}
        </div>
      ) : null}
      {detail.length > 0 ? (
        <div className="muted" data-testid="goal-banner-reason">
          {detail.join(' · ')}
        </div>
      ) : null}
      <div className="goal-controls-actions">
        {word === 'Needs you' && onDone ? (
          <button type="button" data-testid="goal-done-btn" onClick={onDone}>
            I've done it
          </button>
        ) : null}
        <button type="button" data-testid="goal-edit-link" onClick={onEdit}>
          Edit goal
        </button>
        <button type="button" data-testid="goal-clear-btn" onClick={() => writeGoal(row, null)}>
          Clear goal
        </button>
      </div>
    </div>
  );
}
