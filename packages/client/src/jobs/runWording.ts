// What a run row says. A check that turns a fire away is "Skipped", and one
// that broke is "Check broke"; both carry the full reason the server wrote.

import type { JobRunStatus } from '@patch/wire/jobs';

export const RUN_LABEL: Record<JobRunStatus, string> = {
  ok: 'Succeeded',
  'filter-rejected': 'Rejected by its filter',
  'filter-error': 'Filter error',
  'dispatch-error': 'Dispatch error',
  buffered: 'Waiting for its chat',
  queued: 'Queued',
  'slot-timeout': 'Timed out waiting for a slot',
  'chat-error': 'Chat error',
  'gate-held': 'Skipped',
  'gate-error': 'Check broke',
};

export interface RunWords {
  /** "Skipped", "Check broke", … */
  label: string;
  /** The full reason, when the row has one. */
  reason: string | null;
  /** The row's one line: "Skipped: Nothing new", "Check broke". */
  line: string;
}

/** The words for one run row. `error` is the reason the server recorded. */
export function runWords(run: { status: JobRunStatus; error?: string }): RunWords {
  const label = RUN_LABEL[run.status];
  const reason = run.error !== undefined && run.error.trim() !== '' ? run.error : null;
  const line = run.status === 'gate-held' && reason !== null ? `${label}: ${reason}` : label;
  return { label, reason, line };
}
