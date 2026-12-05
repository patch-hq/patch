// GoalBanner — the Goal row of the status list under the chat header (spec/04
// § Goals, spec/14 § Main chat panel — Status list). The goal is set from the
// composer via `/goal <text>` (which also starts a turn with the condition as
// the directive) and cleared with a bare `/goal`. The row is one folded line —
// state pill, goal text, running time and checks — and its pill opens the
// evaluator's detail (tokens, latest reason, Edit goal). Clicking the goal text
// edits it in a modal (re-arms the evaluator on the new text as a fresh goal,
// same as typing a new `/goal`). Editing and the clear (×) control are both
// optimistic, reverting + surfacing a toast on failure (NO FALLBACK).

import { useEffect, useState, type JSX } from 'react';
import { GOAL_PAUSED_BY_STOP_TEXT, goalPausedByStop, errorCopy } from '@patch/wire';
import { CircleCheck, CircleX, Pause, Target, X } from 'lucide-react';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { api } from '../api/rest.js';
import type { ChatRow, GoalPlan } from '../stores/types.js';
import { formatDateTime } from '../lib/formatDateTime.js';
import { GoalEditor, planOf, type GoalDraft } from './GoalEditor.js';
import { StatusPill, StatusRow } from './StatusRow.js';

/**
 * Humanise time elapsed since a goal started: `9m`, `1h 4m`, `3h`. Coarsest
 * two units, no seconds — a running total is read at a glance, not ticked
 * precisely like a countdown to a specific instant (`WakeBar.formatWakeCountdown`).
 */
export function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

/** `3 turns`, `1 turn`, `10 minutes`. */
export function describeEvery(e: { unit: 'turns' | 'minutes'; n: number }): string {
  const unit = e.unit === 'turns' ? 'turn' : 'minute';
  return e.n === 1 ? `1 ${unit}` : `${e.n} ${unit}s`;
}

/** Humanise a token count: `842`, `8.2k`, `1.4M`. */
export function formatTokenCount(n: number): string {
  if (n < 1000) return `${n}`;
  // 999_999 rounds to "1000.0" at one decimal: that is a million, not "1000k".
  if (Number((n / 1000).toFixed(1)) < 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}

export function GoalBanner({
  row,
  onDone,
}: {
  row: ChatRow;
  /** The user says they have done what the goal was waiting on: the goal resumes. Absent: no button. */
  onDone?: () => void;
}): JSX.Element | null {
  const setGoal = useChatStore((s) => s.setGoal);
  const pushError = useUiStore((s) => s.pushError);
  const [now, setNow] = useState(() => Date.now());
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const goal = row.goal;
  const progress = row.goalProgress;

  // Tick the running-time readout. Only while a goal is active — no timer for
  // the (overwhelmingly common) chat with none.
  useEffect(() => {
    if (goal === null) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(t);
  }, [goal]);

  if (goal === null || goal.trim() === '') return null;

  async function writeGoal(next: string | null, plan: GoalPlan = {}): Promise<void> {
    const prev = goal;
    const prevPlan = planOf(row);
    setGoal(row.chatId, next, plan);
    try {
      if (Object.keys(plan).length === 0) await api.setGoal(row.chatId, next);
      else await api.setGoal(row.chatId, next, plan);
    } catch (err) {
      setGoal(row.chatId, prev, prevPlan);
      pushError(next === null ? errorCopy.failed('clear goal') : errorCopy.failed('set goal'), {
        detail: (err as Error).message,
      });
    }
  }

  // An archived chat has stopped all its work (spec/04 § Lifecycle), so its goal
  // is on hold whatever the goal progress says: never drawn as Working.
  const archived = row.status === 'archived';
  const waiting = !archived && progress?.waitingOnUser === true;
  const waitingOthers = !archived && !waiting && progress?.waitingOnOthers === true;
  // Stopped by the person: the server's `lastEnd` says so. The goal's own
  // `pausedByStop` is read only for a host too old to state `lastEnd`.
  const stopped = goalPausedByStop(row.chatStatus, progress?.pausedByStop);
  const paused = archived || stopped || waiting;
  const meta = progress
    ? `${formatElapsed(now - progress.startedAt)} · ${progress.turnsEvaluated} check${progress.turnsEvaluated === 1 ? '' : 's'}${(row.goalQueue ?? []).length > 0 ? ` · ${(row.goalQueue ?? []).length} to follow` : ''}`
    : null;
  const detail: string[] = [];
  if (progress && progress.tokensSpent > 0)
    detail.push(`${formatTokenCount(progress.tokensSpent)} tokens`);
  if (progress?.lastVerdict === 'not_met' && progress.lastReason !== null)
    detail.push(`Not met: ${progress.lastReason}`);
  const queue = row.goalQueue ?? [];
  const remind = row.goalReminderEvery ?? null;
  const checkInEvery = row.goalCheckInEvery ?? null;
  const checkIn = progress?.lastCheckIn ?? null;
  if (checkIn)
    detail.push(
      `Check-in ${checkIn.status === 'on_track' ? 'on track' : 'off track'}: ${checkIn.reason}`,
    );

  const sub =
    paused || waitingOthers || expanded ? (
      <>
        {waitingOthers && (
          <div data-testid="goal-banner-waiting-note">
            Waiting: {progress?.lastReason ?? 'on someone else'}. Nothing is needed from you.
          </div>
        )}
        {paused && (
          <div data-testid="goal-banner-paused-note">
            {archived
              ? 'This chat is archived. Unarchive it to resume.'
              : waiting
                ? `Needs you: ${progress?.lastReason ?? 'the agent is blocked'}.`
                : GOAL_PAUSED_BY_STOP_TEXT}
          </div>
        )}
        {expanded && (queue.length > 0 || remind !== null || checkInEvery !== null) && (
          <div data-testid="goal-banner-plan">
            {queue.length > 0 && <span>Then: {queue.join(' → ')}. </span>}
            {remind !== null && <span>Reminds every {describeEvery(remind)}. </span>}
            {checkInEvery !== null && <span>Checks in every {describeEvery(checkInEvery)}.</span>}
          </div>
        )}
        {expanded && (
          <div data-testid="goal-banner-detail">
            {detail.length > 0 && (
              <span data-testid="goal-banner-reason">{detail.join(' · ')} · </span>
            )}
            <button
              type="button"
              className="status-link status-link-underline"
              data-testid="goal-edit-link"
              onClick={() => setEditing(true)}
            >
              Edit goal
            </button>
          </div>
        )}
      </>
    ) : undefined;

  return (
    <>
      <StatusRow
        testId="goal-banner"
        data-paused={paused ? 'true' : 'false'}
        role="status"
        icon={
          paused ? (
            <Pause size={16} aria-hidden />
          ) : (
            <Target size={16} className="goal-icon-working" aria-hidden />
          )
        }
        label="Goal"
        wrap={expanded}
        meta={meta}
        sub={sub}
        action={
          <>
            {waiting && onDone && (
              <button type="button" data-testid="goal-done-btn" onClick={onDone}>
                I've done it
              </button>
            )}
            <button
              type="button"
              data-testid="goal-clear-btn"
              aria-label="Clear goal"
              title="Clear goal"
              onClick={() => void writeGoal(null)}
            >
              <X size={16} aria-hidden />
            </button>
          </>
        }
      >
        <StatusPill
          testId="goal-pill"
          open={expanded}
          onToggle={() => setExpanded((v) => !v)}
          label={expanded ? 'Hide goal details' : 'Show goal details'}
        >
          {waiting ? 'Needs you' : paused ? 'Paused' : waitingOthers ? 'Waiting' : 'Working'}
        </StatusPill>
        <button
          type="button"
          className="status-link status-grow"
          data-testid="goal-banner-text"
          aria-label="Edit goal"
          title={goal}
          onClick={() => setEditing(true)}
        >
          {goal}
        </button>
      </StatusRow>
      {editing && (
        <GoalEditor
          goal={goal}
          plan={planOf(row)}
          onSave={(d: GoalDraft) => void writeGoal(d.goal, d.plan)}
          onClose={() => setEditing(false)}
        />
      )}
    </>
  );
}

const DISMISSED_KEY = 'patch.finishedGoalDismissed';

function readDismissed(): Record<string, number> {
  const raw = localStorage.getItem(DISMISSED_KEY);
  return raw === null ? {} : (JSON.parse(raw) as Record<string, number>);
}

/**
 * spec/04 § Goals — a finished goal stays viewable as a Goal row in the status
 * list. Folded: outcome pill, goal text, finish time. Opened: duration, checks,
 * tokens and the evaluator's reason, wrapped. Dismissible per finished goal
 * (remembered by its end time, so the next goal to finish shows again).
 */
export function FinishedGoalBanner({
  row,
  onReset,
}: {
  row: ChatRow;
  /** Re-arm the finished goal (met or impossible) and send the agent back to work on it. Absent: no button. */
  onReset?: (condition: string) => void;
}): JSX.Element | null {
  const last = row.lastGoal;
  const [dismissed, setDismissed] = useState<Record<string, number>>(readDismissed);
  const [expanded, setExpanded] = useState(false);
  if (row.goal !== null || last === null || dismissed[row.chatId] === last.endedAt) return null;
  const met = last.outcome === 'met';
  function dismiss(): void {
    const next = { ...dismissed, [row.chatId]: last!.endedAt };
    localStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
    setDismissed(next);
  }
  return (
    <StatusRow
      testId="finished-goal-banner"
      role="status"
      icon={
        met ? (
          <CircleCheck size={16} className="goal-icon-met" aria-hidden />
        ) : (
          <CircleX size={16} aria-hidden />
        )
      }
      label="Goal"
      wrap={expanded}
      meta={<span data-testid="finished-goal-time">{formatDateTime(last.endedAt)}</span>}
      sub={
        expanded ? (
          <div data-testid="finished-goal-detail">
            {formatElapsed(last.endedAt - last.startedAt)} · {last.turns} check
            {last.turns === 1 ? '' : 's'}
            {last.tokens > 0 ? ` · ${formatTokenCount(last.tokens)} tokens` : ''}. {last.reason}
          </div>
        ) : undefined
      }
      action={
        <>
          {onReset && (
            <button
              type="button"
              className="status-link status-link-underline"
              data-testid="finished-goal-reset"
              title="Reset goal"
              onClick={() => onReset(last!.condition)}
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
        </>
      }
    >
      <StatusPill
        testId="finished-goal-pill"
        open={expanded}
        onToggle={() => setExpanded((v) => !v)}
        label={expanded ? 'Hide goal details' : 'Show goal details'}
      >
        {met ? 'Met' : 'Impossible'}
      </StatusPill>
      <span className="status-grow" data-testid="finished-goal-summary" title={last.condition}>
        {last.condition}
      </span>
    </StatusRow>
  );
}
