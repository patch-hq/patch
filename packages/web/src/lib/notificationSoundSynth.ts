// The sounds a notification makes (spec/09 § Notification sounds), as WebAudio
// synthesis.
//
// These are the picks from design/notification-sounds/index.html, drawn with the
// call sounds' note code. A browser tab plays them in the page; the phone and the
// desktop shell play WAV files that `scripts/render-call-sounds.mjs` renders from
// this module, so every surface makes the same sound for the same rung.

import { bell, mallet } from './callSoundSynth.js';

/** One kind of notification that makes a sound. A silent one makes none. */
export type NotificationSoundName = 'normal' | 'urgent' | 'question' | 'timer';

export const NOTIFICATION_SOUND_NAMES: readonly NotificationSoundName[] = [
  'normal',
  'urgent',
  'question',
  'timer',
];

/** Draw the sound (one ring of the timer) into `ctx` from `t`; returns its length in seconds. */
type Draw = (ctx: BaseAudioContext, t: number) => number;

const G4 = 392;
const A4 = 440;
const C5 = 523.25;
const E5 = 659.25;
const C6 = 1046.5;
const E6 = 1318.5;

export const NOTIFICATION_SOUNDS: Record<NotificationSoundName, Draw> = {
  // Normal B: one short, high bell.
  normal: (c, t) => {
    bell(c, t, C6, 0.6, 0.1);
    return 0.7;
  },
  // Urgent B: a rising three-note marimba, twice.
  urgent: (c, t) => {
    for (let r = 0; r < 2; r++) {
      [G4, C5, E5].forEach((f, i) => mallet(c, t + r * 0.75 + i * 0.12, f, 0.45, 0.2));
    }
    return 1.6;
  },
  // Question A: two rising bells, like a voice asking.
  question: (c, t) => {
    bell(c, t, A4, 0.5, 0.13);
    bell(c, t + 0.2, E5, 0.7, 0.13);
    return 0.9;
  },
  // Timer D: a kitchen-timer bell, eight fast strikes; it rings again and
  // again until the timer is stopped.
  timer: (c, t) => {
    for (let i = 0; i < 8; i++) bell(c, t + i * 0.075, E6, 0.25, 0.15);
    return TIMER_RING_S;
  },
};

/** How long one ring of the timer lasts, gap included: rings repeat at this spacing. */
export const TIMER_RING_S = 1.6;

/**
 * How much louder the files are rendered than the sounds are drawn, so the
 * loudest of them peaks at about half of full scale: heard over a room, never
 * clipped. A browser tab plays them as drawn.
 */
export const NOTIFICATION_RENDER_GAIN = 2.1;

/** Play one notification sound in this page. Rejects when the browser will not let the page make sound. */
export async function playNotificationSound(name: NotificationSoundName): Promise<void> {
  const ctx = new AudioContext();
  await ctx.resume();
  const seconds = NOTIFICATION_SOUNDS[name](ctx, ctx.currentTime + 0.02);
  window.setTimeout(() => void ctx.close(), (seconds + 0.5) * 1000);
}

/**
 * Render a sound to samples, at file loudness. `rings` repeats it back to back
 * (the timer's file rings several times, as the alarm keeps going).
 */
export async function renderNotificationSound(
  name: NotificationSoundName,
  sampleRate: number,
  rings = 1,
  Offline: typeof OfflineAudioContext = OfflineAudioContext,
): Promise<AudioBuffer> {
  const draw = NOTIFICATION_SOUNDS[name];
  const seconds = draw(new Offline(1, 1, sampleRate), 0);
  const ctx = new Offline(1, Math.ceil(seconds * rings * sampleRate), sampleRate);
  for (let r = 0; r < rings; r++) draw(ctx, r * seconds);
  const buffer = await ctx.startRendering();
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i]! *= NOTIFICATION_RENDER_GAIN;
  return buffer;
}
