// A timer going off reaches a put-away phone by push (spec/16 § Timers and
// alarms). A phone that rings timers natively is sent the ring data only: its
// own receiver posts a notification that repeats the timer sound until the
// timer is stopped, and a `timer_ended` push takes it down when the timer stops
// anywhere else. An older phone is sent an ordinary notification on the timer
// channel, which plays the sound once.

import type { Timer } from '@patch/wire';
import type { PushPayload } from './policy.js';

/** What the ring says: the same words on every phone. */
export function timerRingText(t: Pick<Timer, 'kind' | 'label'>): { title: string; body: string } {
  return {
    title: t.kind === 'alarm' ? 'Alarm' : 'Timer',
    body: t.label !== '' ? `${t.label} is done` : 'Time is up',
  };
}

/** The ring for a phone that rings timers natively: data only, strings only (FCM). */
export function nativeTimerRingPayload(t: Pick<Timer, 'id' | 'kind' | 'label'>): PushPayload {
  const { title, body } = timerRingText(t);
  return {
    title,
    body,
    data: { kind: 'timer', timerId: t.id, title, body },
    urgent: true,
    dataOnly: true,
  };
}

/** The ring for an older phone: an ordinary notification on the timer channel. */
export function timerRingPayload(t: Pick<Timer, 'id' | 'kind' | 'label'>): PushPayload {
  return {
    ...timerRingText(t),
    data: { kind: 'timer', timerId: t.id },
    urgent: true,
    sound: 'timer',
  };
}

/** Tells a phone a timer has stopped ringing, so its native ring is taken down. */
export function timerEndedPayload(timerId: string): PushPayload {
  return { title: '', body: '', data: { kind: 'timer_ended', timerId }, dataOnly: true };
}

/**
 * Follows which timers are ringing across `timers.changed`, and says which
 * stopped ringing since the last change (stopped, cancelled, snoozed, timed out).
 */
export class RingingTimers {
  private ringing = new Set<string>();

  /** Every live timer; returns the ids that were ringing and are not any more. */
  update(timers: readonly Pick<Timer, 'id' | 'state'>[]): string[] {
    const now = new Set(timers.filter((t) => t.state === 'ringing').map((t) => t.id));
    const ended = [...this.ringing].filter((id) => !now.has(id));
    this.ringing = now;
    return ended;
  }
}
