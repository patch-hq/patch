// What the dispatcher decides, as pure functions of facts: whether a fire is
// held by its window, where an arriving fire goes, and what a restart makes of each state.

import { inRunWindow, jobInertReason } from '@patch/wire/jobs';
import type { FireState, LiveFire } from './fire.js';
import { grantedWork } from './grants.js';
import type { RunTrigger } from './outcomes.js';
import type { Job } from './types.js';

/** A fire the clock makes: another follows at the next tick, so it is the only kind that may be skipped. */
export function scheduledTrigger(trigger: RunTrigger): boolean {
  return trigger === 'cron' || trigger === 'recurrence';
}

/** A manual run is a person asking for it now, so it is never held. */
export function heldByWindow(job: Job, trigger: RunTrigger, now: number): boolean {
  return job.window !== undefined && trigger !== 'manual' && !inRunWindow(job.window, now);
}

/**
 * Why a fire whose check has just passed must not start, from the job as it is stored now, or null
 * when it may. A manual run is a person's own snapshot (a draft included) and is never second-guessed.
 * `deleted` has no row: the job it would be written under is gone.
 */
export function whyNotAfterCheck(
  fired: Job,
  stored: Job | null,
  trigger: RunTrigger,
): { deleted: true } | { reason: string } | null {
  if (trigger === 'manual') return null;
  if (stored === null) return { deleted: true };
  const inert = jobInertReason(stored);
  if (inert !== null) {
    return {
      reason: `the job was ${inert === 'archived' ? 'archived' : 'switched off'} while its check was running, so the fire did not start`,
    };
  }
  // The trigger is how a fire arrived, not what it runs: moving a schedule's zone must not cancel one.
  if (grantedWork({ ...fired, trigger: stored.trigger }) !== grantedWork(stored)) {
    return { reason: 'the job was edited while its check was running, so the fire did not start' };
  }
  return null;
}

/** `queue` is the bare limit; the older `concurrency` is `queue` without a key. `parallel` and `append` carry none. */
export function limitOf(job: Job): number | undefined {
  const q = job.queueing;
  return q?.mode === 'queue' ? (q.concurrency ?? 1) : job.concurrency;
}

export interface Facts {
  limit: number | undefined;
  /** Fires already waiting in the scope. */
  queued: number;
  /** Slots the scope holds. */
  inFlight: number;
  /** The fire delivers into a chat its job already holds a slot on: it opens no new one. */
  intoOwnChat: boolean;
  hostOnline: boolean;
}

/**
 * A fire waits behind its queue even when a slot is free, since jumping the line
 * would break the FIFO promise to work already waiting.
 */
export function nextState(f: Facts): 'queue' | 'waiting_host' | 'send' {
  if (f.limit !== undefined && !f.intoOwnChat && (f.queued > 0 || f.inFlight >= f.limit)) {
    return 'queue';
  }
  return f.hostOnline ? 'send' : 'waiting_host';
}

/**
 * What a fire found on disk at boot becomes. The host's answer for a sent fire
 * died with the process, so a sent fire is only worth keeping where it holds a
 * slot (running) or its result can still arrive (a script). Null means it cannot
 * be kept, and someone must say what became of it. What waited for a chat to be
 * made waits for a host again: the chat is by then known, or the fire makes it.
 */
export function restoredState(f: LiveFire): FireState | null {
  if (f.state === 'waiting_chat') return 'waiting_host';
  if (f.state !== 'sent') return f.state;
  if (f.slot === true) return 'running';
  return f.delivery.kind === 'exec' ? 'unanswered' : null;
}
