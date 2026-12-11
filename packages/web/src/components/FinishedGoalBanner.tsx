// spec/04 § Goals — a finished goal stays viewable until it is dismissed. Remembered by its end
// time, so the next goal to finish shows again.

import { useState, type JSX } from 'react';
import { CircleCheck, CircleX, X } from 'lucide-react';
import { count, formatRunElapsed } from '@patch/wire';
import { formatDateTime } from '../lib/formatDateTime.js';
import { formatTokenCount } from '../lib/goalFormat.js';
import type { ChatRow } from '../stores/types.js';

const DISMISSED_KEY = 'patch.finishedGoalDismissed';

function readDismissed(): Record<string, number> {
  const raw = localStorage.getItem(DISMISSED_KEY);
  return raw === null ? {} : (JSON.parse(raw) as Record<string, number>);
}

export function FinishedGoalBanner({
  row,
  onReset,
}: {
  row: ChatRow;
  /** Re-arm the finished goal and send the agent back to work on it. Absent: no button. */
  onReset?: (condition: string) => void;
}): JSX.Element | null {
  const last = row.lastGoal;
  const [dismissed, setDismissed] = useState<Record<string, number>>(readDismissed);
  if (row.goal !== null || last === null || dismissed[row.chatId] === last.endedAt) return null;
  const met = last.outcome === 'met';
  function dismiss(): void {
    const next = { ...dismissed, [row.chatId]: last!.endedAt };
    localStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
    setDismissed(next);
  }
  return (
    <div className="finished-goal" data-testid="finished-goal-banner" role="status">
      <div className="finished-goal-head">
        {met ? (
          <CircleCheck size={16} className="goal-icon-met" aria-hidden />
        ) : (
          <CircleX size={16} aria-hidden />
        )}
        <b data-testid="finished-goal-pill">{met ? 'Met' : 'Impossible'}</b>
        <span
          className="finished-goal-text"
          data-testid="finished-goal-summary"
          title={last.condition}
        >
          {last.condition}
        </span>
        <span className="muted" data-testid="finished-goal-time">
          {formatDateTime(last.endedAt)}
        </span>
        {onReset && (
          <button
            type="button"
            data-testid="finished-goal-reset"
            onClick={() => onReset(last.condition)}
          >
            Reset
          </button>
        )}
        <button
          type="button"
          data-testid="finished-goal-dismiss"
          aria-label="Dismiss"
          title="Dismiss"
          onClick={dismiss}
        >
          <X size={16} aria-hidden />
        </button>
      </div>
      <div className="muted" data-testid="finished-goal-detail">
        {formatRunElapsed(last.startedAt, last.endedAt)} · {count(last.turns, 'check')}
        {last.tokens > 0 ? ` · ${formatTokenCount(last.tokens)} tokens` : ''}. {last.reason}
      </div>
    </div>
  );
}
