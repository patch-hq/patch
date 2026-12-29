import type { Timer } from './events.js';

/** What a timer's ring says: the same words on every phone. */
export function timerRingText(t: Pick<Timer, 'kind' | 'label'>): { title: string; body: string } {
  return {
    title: t.kind === 'alarm' ? 'Alarm' : 'Timer',
    body: t.label !== '' ? `${t.label} is done` : 'Time is up',
  };
}
