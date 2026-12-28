// What the job form remembers between its choices, so that going from "Repeats"
// to "One-off" and back, or from "Every time" to "Check passes" and back, gives
// back what was typed. It lives on the draft as `draft.form` and is never sent
// and never makes a draft dirty on its own.

import type { Job, JobGate, JobTrigger, Queueing } from '@patch/wire/jobs';
import type { AddressDraft } from './webhookCheck.js';

/** The seven shapes a job's When can take. The first three repeat, the rest are one-offs. */
export type Shape =
  | 'repeat-schedule'
  | 'repeat-webhook'
  | 'repeat-follows'
  | 'once-time'
  | 'once-check'
  | 'once-webhook'
  | 'once-other';

/** What a shape had in it when the form last left it. */
export interface Snapshot {
  trigger: JobTrigger;
  address: AddressDraft | null;
  scheduleText: string;
}

export interface StashedGate {
  gate: JobGate;
  /** It sat where the job's action sits, so it moves with it when it comes back. */
  followed: boolean;
  /** It was in force when it was put away, because the form moved to a shape with no check. False when the person chose "Every time". */
  on: boolean;
}

export interface FormState {
  snapshots: Partial<Record<Shape, Snapshot>>;
  /** The last shape in force of each kind, so "One-off" opens on the one-off the person had. */
  last: { repeat: Shape | null; once: Shape | null };
  /** The check, while the choice in force has none. */
  gate: StashedGate | null;
  /** The date, time and minutes as typed, which may not be a valid trigger yet. Null until one is typed; a null field is untouched. */
  once: { date: string | null; time: string | null; every: string | null } | null;
  /** The weekdays picked, kept while "Every day" is chosen. */
  weekdays: number[] | null;
  /** The hours picked, kept while "All day" is chosen. */
  hours: { start: string; end: string } | null;
  /** The limits of each way of handling a fire that is already running, kept while another is chosen. */
  running: {
    queue: Extract<Queueing, { mode: 'queue' }> | null;
    append: Extract<Queueing, { mode: 'append' }> | null;
    /** The person has set "If already running", so its default no longer moves with the check. */
    chosen: boolean;
  };
}

export function blankForm(): FormState {
  return {
    snapshots: {},
    last: { repeat: null, once: null },
    gate: null,
    once: null,
    weekdays: null,
    hours: null,
    running: { queue: null, append: null, chosen: false },
  };
}

/** A job as the form first reads it: the shape that fits its trigger, gate and `oneOff`. */
export type ShapeSource = Pick<Job, 'trigger' | 'gate' | 'oneOff'>;
