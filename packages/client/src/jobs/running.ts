// "If already running": one control over the job's two overlapping settings,
// `concurrency` (older, bare) and `queueing` (parallel | queue | append).
//
//   Start another   every fire runs at once
//   Queue / Skip    N at a time, optionally per key; the rest wait (Queue) or,
//                   for a scheduled job with a check, are skipped (Skip)
//   Same chat       fires go into one chat that is started afresh by limits
//
// The two stored forms are never both written: choosing here sets `queueing`
// and clears `concurrency`. A stored bare `concurrency` reads as Queue and is
// left alone until the person touches this control.

import type { Queueing } from '@patch/wire/jobs';
import { deepEqual } from '../lib/deepEqual.js';
import { type JobDraft } from './draft.js';

export type RunningMode = 'parallel' | 'queue' | 'append';

type QueueMode = Extract<Queueing, { mode: 'queue' }>;
type AppendMode = Extract<Queueing, { mode: 'append' }>;

export function runningMode(draft: JobDraft): RunningMode {
  if (draft.queueing) return draft.queueing.mode;
  return draft.concurrency !== null ? 'queue' : 'parallel';
}

/** A scheduled job with a check skips a fire that finds it still running; everything else queues it. */
export function skipsWhenRunning(draft: JobDraft): boolean {
  const { trigger } = draft;
  return draft.gate !== null && (trigger.type === 'cron' || trigger.type === 'recurrence');
}

export interface RunningOption {
  id: RunningMode;
  label: 'Start another' | 'Queue' | 'Skip' | 'Same chat';
}

/** The buttons: "Same chat" only where the action keeps its chat. */
export function runningOptions(draft: JobDraft): RunningOption[] {
  const out: RunningOption[] = [
    { id: 'parallel', label: 'Start another' },
    { id: 'queue', label: skipsWhenRunning(draft) ? 'Skip' : 'Queue' },
  ];
  if (draft.action.type === 'continue' || runningMode(draft) === 'append') {
    out.push({ id: 'append', label: 'Same chat' });
  }
  return out;
}

/** "Run [N] at a time" and "for each [key]" under Queue/Skip. */
export interface QueueSettings {
  /** How many at a time; 1 when unset. */
  atATime: number;
  /** A template naming what a fire is about; '' for the job as a whole. */
  key: string;
}

export function queueSettings(draft: JobDraft): QueueSettings | null {
  if (runningMode(draft) !== 'queue') return null;
  const q = draft.queueing;
  if (q?.mode === 'queue') return { atATime: q.concurrency ?? 1, key: q.key ?? '' };
  return { atATime: draft.concurrency ?? 1, key: '' };
}

/** "New chat after": idle minutes, age in minutes, runs, and whether its work is finished. */
export interface AppendSettings {
  idleMinutes: number | null;
  ageMinutes: number | null;
  runs: number | null;
  whenFinished: boolean;
}

const toMinutes = (ms: number | undefined): number | null =>
  ms === undefined ? null : ms / 60_000;
const toMs = (min: number | null): number | undefined => (min === null ? undefined : min * 60_000);

export function appendSettings(draft: JobDraft): AppendSettings | null {
  const q = draft.queueing;
  if (q?.mode !== 'append') return null;
  return {
    idleMinutes: toMinutes(q.idleTimeoutMs),
    ageMinutes: toMinutes(q.resetAfterMs),
    runs: q.resetAfterMessages ?? null,
    whenFinished: q.followActivity === true,
  };
}

/** Drop the keys whose value is undefined: the wire's queueing is strict and absent means unset. */
function clean<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

function remember(draft: JobDraft): JobDraft['form'] {
  const q = draft.queueing;
  const running = { ...draft.form.running, chosen: true };
  if (q?.mode === 'queue') running.queue = q;
  else if (q?.mode === 'append') running.append = q;
  else if (draft.concurrency !== null)
    running.queue = { mode: 'queue', concurrency: draft.concurrency };
  return { ...draft.form, running };
}

const ONE_AT_A_TIME: QueueMode = { mode: 'queue', concurrency: 1 };

/**
 * What "If already running" starts on, for a new job nobody has set it for. A scheduled job with a
 * check runs one at a time: its check would find the same thing again while the last run is still
 * dealing with it. Any other job starts another. A stored job is never changed by this.
 */
export function withRunningDefault(draft: JobDraft): JobDraft {
  if (draft.base !== null || draft.form.running.chosen || draft.concurrency !== null) return draft;
  if (draft.queueing !== null && !deepEqual(draft.queueing, ONE_AT_A_TIME)) return draft;
  const queueing = !draft.oneOff && skipsWhenRunning(draft) ? ONE_AT_A_TIME : null;
  return deepEqual(draft.queueing, queueing) ? draft : { ...draft, queueing };
}

/** Choose how a fire that finds the job running is handled. What each way had is kept for coming back to it. */
export function setRunningMode(draft: JobDraft, mode: RunningMode): JobDraft {
  if (runningMode(draft) === mode) return draft;
  const form = remember(draft);
  if (mode === 'parallel') return { ...draft, form, queueing: null, concurrency: null };
  if (mode === 'queue') {
    return { ...draft, form, queueing: form.running.queue ?? { mode: 'queue' }, concurrency: null };
  }
  return {
    ...draft,
    form,
    queueing: form.running.append ?? { mode: 'append', followActivity: true },
    concurrency: null,
  };
}

function editQueue(draft: JobDraft, change: Partial<QueueMode>): JobDraft {
  const cur = queueSettings(draft);
  if (!cur) throw new Error('the job is not set to queue');
  const q = draft.queueing;
  // The limit as stored, so a queue that never named one does not start naming 1.
  const stored = q?.mode === 'queue' ? q.concurrency : (draft.concurrency ?? undefined);
  const next = clean({
    mode: 'queue',
    concurrency: stored,
    ...(cur.key !== '' ? { key: cur.key } : {}),
    ...change,
  } as QueueMode);
  return { ...draft, form: remember(draft), queueing: next, concurrency: null };
}

/** "Run N at a time". */
export function setAtATime(draft: JobDraft, n: number): JobDraft {
  return editQueue(draft, { concurrency: n });
}

/** "for each …": the template, '' for none. */
export function setQueueKey(draft: JobDraft, key: string): JobDraft {
  return editQueue(draft, { key: key === '' ? undefined : key });
}

function editAppend(draft: JobDraft, change: Partial<AppendMode>): JobDraft {
  const q = draft.queueing;
  if (q?.mode !== 'append') throw new Error('the job is not set to use the same chat');
  return { ...draft, queueing: clean({ ...q, ...change }) };
}

/** Start a new chat after this many idle minutes; null for never. */
export const setIdleMinutes = (draft: JobDraft, minutes: number | null): JobDraft =>
  editAppend(draft, { idleTimeoutMs: toMs(minutes) });

/** Start a new chat once this old, in minutes; null for never. */
export const setAgeMinutes = (draft: JobDraft, minutes: number | null): JobDraft =>
  editAppend(draft, { resetAfterMs: toMs(minutes) });

/** Start a new chat after this many runs; null for never. */
export const setRuns = (draft: JobDraft, runs: number | null): JobDraft =>
  editAppend(draft, { resetAfterMessages: runs ?? undefined });

/** Start a new chat once the chat has finished its work. */
export const setWhenFinished = (draft: JobDraft, on: boolean): JobDraft =>
  editAppend(draft, { followActivity: on ? true : undefined });
