// The goal row of the status list under the chat header (spec/04 § Goals,
// spec/14 § Main chat panel). Folded it is one line: phase, the goal being worked
// on, its place in the set and how long it has run. Opened it lists the goals in
// order with their checklists. A finished set is the same row.

import { useState, type JSX } from 'react';
import { CircleCheck, CircleX, Target, X } from 'lucide-react';
import {
  GOAL_STRICTNESS_LABELS,
  count,
  goalPosition,
  goalSetOpen,
  goalTitle,
  shortSpan,
  type GoalMark,
  type GoalPhase,
  type GoalSetView,
  type GoalView,
} from '@patch/wire';
import { useUiStore } from '../../stores/uiStore.js';
import type { ChatRow } from '../../stores/types.js';
import { StatusPill, StatusRow } from '../StatusRow.js';
import { setGoal } from './setGoal.js';

const PHASE_LABEL: Record<GoalPhase, string> = {
  working: 'Working',
  needs_you: 'Needs you',
  waiting: 'Waiting',
  paused: 'Paused',
  met: 'Met',
  impossible: 'Impossible',
};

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

export function GoalRow({ row }: { row: ChatRow }): JSX.Element | null {
  const [expanded, setExpanded] = useState(false);
  const set = row.goalSet;
  if (!set) return null;

  const open = goalSetOpen(set);
  const shown = set.goals[Math.min(set.current, set.goals.length - 1)]!;
  const position = goalPosition(set);
  const elapsed = shortSpan((set.endedAt ?? Date.now()) - set.startedAt);
  const Icon = open ? Target : set.phase === 'met' ? CircleCheck : CircleX;
  const edit = (): void => useUiStore.getState().openGoalEditor({ chatId: row.chatId });

  return (
    <StatusRow
      testId="goal-row"
      data-phase={set.phase}
      role="status"
      icon={
        <Icon
          size={16}
          className={set.phase === 'met' ? 'goal-icon-met' : 'goal-icon-working'}
          aria-hidden
        />
      }
      label="Goal"
      wrap={expanded}
      meta={[position, elapsed].filter((m) => m !== null).join(' · ')}
      sub={
        expanded ? (
          <div data-testid="goal-detail">
            <Goals set={set} />
            <div className="g-foot">
              {count(set.checks, 'check')} · {GOAL_STRICTNESS_LABELS[set.strictness].label}
              <button
                type="button"
                className="status-link status-link-underline"
                data-testid="goal-edit-link"
                onClick={edit}
              >
                Edit goal
              </button>
            </div>
          </div>
        ) : undefined
      }
      action={
        <button
          type="button"
          data-testid="goal-clear-btn"
          aria-label="Clear goal"
          title="Clear goal"
          onClick={() => void setGoal(row.chatId, null)}
        >
          <X size={16} aria-hidden />
        </button>
      }
    >
      <StatusPill
        testId="goal-pill"
        open={expanded}
        onToggle={() => setExpanded((v) => !v)}
        label={expanded ? 'Hide goal details' : 'Show goal details'}
      >
        {PHASE_LABEL[set.phase]}
      </StatusPill>
      <button
        type="button"
        className="status-link status-grow"
        data-testid="goal-row-text"
        aria-label="Edit goal"
        title={goalTitle(shown)}
        onClick={edit}
      >
        {goalTitle(shown)}
      </button>
    </StatusRow>
  );
}
