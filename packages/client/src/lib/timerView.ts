import type { Timer } from '@patch/wire';
import { formatDuration } from './duration.js';

/** A timer row's name, state and face (`Done` once it rings). */
export function timerRowView(timer: Timer, now: number) {
  const ringing = timer.state === 'ringing';
  const paused = timer.state === 'paused';
  const name = timer.label !== '' ? timer.label : timer.kind === 'alarm' ? 'Alarm' : 'Timer';
  const left = paused ? timer.leftMs! : timer.endsAt - now;
  return { name, ringing, paused, face: ringing ? 'Done' : formatDuration(left, 'clock') };
}
