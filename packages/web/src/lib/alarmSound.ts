// The sound of a ringing timer: the timer notification sound (spec/09 §
// Notification sounds), rung again and again until stopped. Returns the stop
// function. A browser that has not yet let the page make sound leaves the
// context suspended; resume() rejecting is not swallowed.

import { NOTIFICATION_SOUNDS, TIMER_RING_S } from './notificationSoundSynth.js';

export function startAlarm(): () => void {
  const ctx = new window.AudioContext();
  const ring = (): void => {
    NOTIFICATION_SOUNDS.timer(ctx, ctx.currentTime + 0.02);
  };
  void ctx.resume().then(ring);
  const h = setInterval(ring, TIMER_RING_S * 1000);
  return () => {
    clearInterval(h);
    void ctx.close();
  };
}
