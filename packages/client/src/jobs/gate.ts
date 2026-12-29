// A job's check (`job.gate` on the wire) and where it runs. A new check is
// placed where the job's action is and goes with it when the action moves; one
// placed somewhere else is left where it is.

import type { JobAction, JobGate, JobGateTestResult } from '@patch/wire/jobs';
import type { JobDraft } from './draft.js';

export interface Place {
  hostId: string;
  folder: string;
}

/** Where an action runs; null for one that names no place of its own (it goes to an existing chat). */
export function placeOf(action: JobAction): Place | null {
  return action.type === 'message' ? null : { hostId: action.hostId, folder: action.folder };
}

const samePlace = (a: Place, b: Place): boolean => a.hostId === b.hostId && a.folder === b.folder;

/** Does the check run somewhere other than where the action does? Then the form says where. */
export function gateElsewhere(draft: JobDraft): boolean {
  const place = placeOf(draft.action);
  return draft.gate !== null && place !== null && !samePlace(draft.gate, place);
}

/** A check with nothing typed yet, placed on the job's host and folder (or `fallback` for a job with no place of its own). */
export function blankGate(draft: JobDraft, fallback?: Place): JobGate {
  const place = placeOf(draft.action) ?? fallback ?? { hostId: '', folder: '' };
  return { ...place, command: '' };
}

/** Change what the check runs, keeping where it runs and its time limit. */
export function withGateCommand(draft: JobDraft, command: string): JobDraft {
  if (draft.gate === null) throw new Error('withGateCommand: the job has no check');
  return { ...draft, gate: { ...draft.gate, command } };
}

/** Move the check to another host and folder. It then stays there when the action moves. */
export function withGatePlace(draft: JobDraft, place: Place): JobDraft {
  if (draft.gate === null) throw new Error('withGatePlace: the job has no check');
  return { ...draft, gate: { ...draft.gate, ...place } };
}

/**
 * After an edit to the action: a check that sat where the action sat moves to
 * where it now is. One that sat elsewhere, or a job with no check, is returned as is.
 */
export function followPlace(before: JobDraft, after: JobDraft): JobDraft {
  const was = placeOf(before.action);
  const now = placeOf(after.action);
  const { gate } = after;
  if (!was || !now || gate === null || samePlace(was, now)) return after;
  if (!samePlace(gate, was)) return after;
  return { ...after, gate: { ...gate, ...now } };
}

/** What a test of the check found, in the words the form's result line uses. */
export interface GateTestView {
  state: 'run' | 'skip' | 'broken';
  /** "Would run", "Would skip" or "Check broke". */
  title: string;
  /** What it printed (run), its reason (skip), or why it broke. */
  text: string;
}

export function gateTestView(r: JobGateTestResult): GateTestView {
  const out = r.stdout.trim().replace(/\s*\n\s*/g, '  ');
  if (r.result === 'run') return { state: 'run', title: 'Would run', text: out };
  if (r.result === 'skip') return { state: 'skip', title: 'Would skip', text: r.reason ?? out };
  return { state: 'broken', title: 'Check broke', text: r.reason ?? out };
}
