// JobTickBar — the persistent bar under the chat header for a chat that
// scheduled jobs re-prompt (spec/14 § Main chat panel — Job tick bar). Same look
// as the WakeBar it stacks with: job name, cadence, a live countdown to the next
// fire, and a thin progress line. It shows the whole time, waiting between ticks.
// The bar sits at the top; nothing goes above the composer.

import {
  refreshJobTicks,
  soonestTick,
  tickCountdown,
  tickProgress,
  tickSchedule,
  useChatJobTicks,
  useNow,
} from '@patch/client';
import { useEffect, type JSX } from 'react';
import { CalendarClock } from 'lucide-react';

/** Ask for fresh times a moment after the soonest fire, so the next tick replaces a spent one. */
function useRefreshAfterFire(chatId: string, fireAt: number | null, now: number): void {
  const due = fireAt !== null && now >= fireAt;
  useEffect(() => {
    if (!due) return;
    const t = setTimeout(() => refreshJobTicks(chatId), 1500);
    return () => clearTimeout(t);
  }, [chatId, due, fireAt]);
}

export function JobTickBar({ chatId }: { chatId: string }): JSX.Element | null {
  const { jobs, error } = useChatJobTicks(chatId);
  const soonest = soonestTick(jobs);
  const now = useNow(jobs.length > 0);
  useRefreshAfterFire(chatId, soonest?.nextFireAt ?? null, now);

  // Most chats have no scheduled job, so the bar draws nothing while it loads or waits; a refusal with
  // nothing held says so and offers Retry (spec/12 § Loading).
  if (error !== null && jobs.length === 0) {
    return (
      <div className="wake-bar job-tick-bar" data-testid="job-tick-bar-error" role="status">
        <span className="wake-bar-label">Could not load scheduled jobs: {error}</span>
        <button
          type="button"
          className="btn btn-sm"
          data-testid="job-tick-bar-retry"
          onClick={() => refreshJobTicks(chatId)}
        >
          Retry
        </button>
      </div>
    );
  }
  if (jobs.length === 0) return null;

  return (
    <div className="job-tick-bars" data-testid="job-tick-bars">
      {jobs.map((job) => {
        const progress = tickProgress(job, now);
        return (
          <div
            key={job.jobId}
            className="wake-bar job-tick-bar"
            data-testid="job-tick-bar"
            role="status"
          >
            <CalendarClock size={14} aria-hidden />
            <span className="job-tick-name" data-testid="job-tick-name" title={job.name}>
              {job.name}
            </span>
            <span className="job-tick-schedule" data-testid="job-tick-schedule">
              {tickSchedule(job)}
            </span>
            <span className="job-tick-countdown" data-testid="job-tick-countdown">
              {job.nextFireAt === null
                ? 'no next run'
                : `next ${tickCountdown(job.nextFireAt, now)}`}
            </span>
            {progress !== null ? (
              <span className="job-tick-progress" aria-hidden>
                <i data-testid="job-tick-progress" style={{ width: `${progress * 100}%` }} />
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
