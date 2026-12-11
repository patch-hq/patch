import type { JSX } from 'react';
import {
  GOAL_PAUSED_BY_STOP_TEXT,
  GOAL_STRICTNESS_LABELS,
  count,
  formatRunElapsed,
  goalPosition,
  goalSetOpen,
  goalStateWord,
  goalTitle,
  type GoalMark,
  type GoalSetView,
  type GoalView,
} from '@patch/wire';
import { useNow } from '../../lib/useNow.js';
import type { ChatRow } from '../../stores/types.js';
import { setGoal } from '../goal/setGoal.js';

const MARK_GLYPH: Record<GoalMark, string> = { open: '○', done: '✓', needs_you: '○' };

function Goals({ set }: { set: GoalSetView }): JSX.Element {
  return (
    <ul className="g-seq" data-testid="goal-list">
      {set.goals.map((goal: GoalView, i) => (
        <li key={goal.id} className={i === set.current ? 'cur' : ''} data-testid="goal-list-goal">
          <span className="m">{goal.outcome === 'met' ? '✓' : '○'}</span>
          <span>
            {goalTitle(goal)}
            {goal.items.length > 0 && (
              <ul className="sub">
                {goal.items.map((item) => (
                  <li
                    key={item.id}
                    className={item.mark === 'open' ? '' : item.mark}
                    data-mark={item.mark}
                  >
                    <span className="m">{MARK_GLYPH[item.mark]}</span>
                    {item.text}
                  </li>
                ))}
              </ul>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

function stateNote(row: ChatRow, word: ReturnType<typeof goalStateWord>): string | null {
  if (word !== 'Paused') return null;
  return row.status === 'archived'
    ? 'This chat is archived. Unarchive it to resume.'
    : GOAL_PAUSED_BY_STOP_TEXT;
}

/** The goals with their checklists and marks, and the set's own controls. */
export function GoalControls({
  row,
  set,
  onEdit,
}: {
  row: ChatRow;
  set: GoalSetView;
  onEdit: () => void;
}): JSX.Element {
  const now = useNow(true);
  const word = goalStateWord(row);
  const note = stateNote(row, word);
  const position = goalPosition(set);
  return (
    <div className="goal-controls" data-testid="goal-controls">
      <div className="goal-controls-actions">
        {goalSetOpen(set) ? (
          <button type="button" data-testid="goal-edit-link" onClick={onEdit}>
            Edit goal
          </button>
        ) : null}
        <button
          type="button"
          data-testid="goal-clear-btn"
          onClick={() => void setGoal(row.chatId, null)}
        >
          Clear goal
        </button>
      </div>
      <div className="goal-controls-goal">
        <Goals set={set} />
      </div>
      {note ? <div data-testid="goal-banner-note">{note}</div> : null}
      <div className="muted" data-testid="goal-banner-meta">
        {[
          formatRunElapsed(set.startedAt, set.endedAt ?? now),
          count(set.checks, 'check'),
          GOAL_STRICTNESS_LABELS[set.strictness].label,
          position,
        ]
          .filter((m) => m !== null)
          .join(' · ')}
      </div>
    </div>
  );
}
