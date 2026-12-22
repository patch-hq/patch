import type { JSX } from 'react';
import { goalSetOpen, type GoalSetView } from '@patch/wire';
import { formatClock } from '../../lib/formatDateTime.js';
import { setGoal } from './setGoal.js';

const CHECK_LABEL = {
  complete: 'Complete',
  not_complete: 'Not complete',
  waiting: 'Waiting',
  failed: 'Check failed',
} as const;

/** The goals in order, the current goal's checklist with the judge's notes, and the last check. */
export function GoalPanel({
  chatId,
  set,
  onEdit,
  onOpenJudge,
}: {
  chatId: string;
  set: GoalSetView;
  onEdit: () => void;
  onOpenJudge: (judgeChatId: string) => void;
}): JSX.Element {
  const current = set.goals[Math.min(set.current, set.goals.length - 1)]!;
  const check = set.lastCheck;
  return (
    <div className="goal-panel" data-testid="goal-controls">
      <div className="goal-panel-head">
        <h2>Goal</h2>
        {goalSetOpen(set) ? (
          <button type="button" className="btn" data-testid="goal-edit-link" onClick={onEdit}>
            Edit
          </button>
        ) : null}
        <button
          type="button"
          className="icon-btn"
          data-testid="goal-clear-btn"
          aria-label="Clear goal"
          onClick={() => void setGoal(chatId, null)}
        >
          ×
        </button>
      </div>
      <ol className="goal-seq" data-testid="goal-list">
        {set.goals.map((goal, i) => {
          const isCurrent = goal === current && !goal.complete;
          return (
            <li
              key={goal.id}
              className={goal.complete ? 'past' : ''}
              data-testid="goal-list-goal"
              aria-current={isCurrent ? 'step' : undefined}
            >
              <div className="goal-seq-head">
                <span className={`goal-num${goal.complete ? ' d' : isCurrent ? ' c' : ''}`}>
                  {goal.complete ? '✓' : i + 1}
                </span>
                {isCurrent ? <b>{goal.title}</b> : goal.title}
              </div>
              {isCurrent && goal.items.length > 0 ? (
                <ul className="goal-items">
                  {goal.items.map((item) => (
                    <li key={item.id} className={item.mark} data-mark={item.mark}>
                      <span className="m">{item.mark === 'done' ? '✓' : '○'}</span>
                      <span>
                        {item.text}
                        {item.note ? <span className="nt">{item.note}</span> : null}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ol>
      {check ? (
        <>
          <div className="goal-sec">Last check</div>
          <div className="goal-check" data-testid="goal-last-check">
            <span className="goal-check-time">{formatClock(check.at)}</span>
            <span className={`goal-lab ${check.result === 'failed' ? 'bad' : ''}`}>
              {CHECK_LABEL[check.result]}
            </span>
            <span className="sp" />
            {current.judgeChatId ? (
              <button
                type="button"
                className="goal-open status-link"
                data-testid="goal-judge-open"
                onClick={() => onOpenJudge(current.judgeChatId!)}
              >
                Open
              </button>
            ) : null}
          </div>
          {check.message ? <p className="goal-check-msg">“{check.message}”</p> : null}
        </>
      ) : null}
    </div>
  );
}
