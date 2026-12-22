// The sounds a call makes (spec/07 § Call sounds), as WebAudio synthesis.
//
// These are the picks from design/voice-handoff-chat/sounds/index.html, drawn
// by the same note and envelope code so they sound the same. The web and
// desktop app render them in the page; the phone ships them as WAV files that
// `scripts/render-call-sounds.mjs` renders from this module, so every surface
// plays the same sound for the same state.

/** One state's sound. */
export type CallSoundName =
  | 'connecting'
  | 'connected'
  | 'passed-to-agent'
  | 'reconnecting'
  | 'reconnected'
  | 'paused'
  | 'ended'
  | 'agent-calling'
  | 'agent-working'
  | 'switched'
  | 'failed';

/** How often the reconnecting sound repeats while the line is reconnecting (spec/07 § Call sounds). */
export const RECONNECTING_EVERY_S = 5;

export interface CallSoundSpec {
  /**
   * Draw the sound into `ctx` from time `t`; returns its length in seconds. A
   * looping sound's length is one cycle, so cycles played back to back keep the
   * design's spacing.
   */
  draw: (ctx: BaseAudioContext, t: number) => number;
  /** Repeats until the state it marks ends (connecting, reconnecting, ringing, working). */
  loop: boolean;
}

interface NoteOpts {
  type?: OscillatorType;
  gain?: number;
  attack?: number;
}

// One note with a soft attack and decay.
export function note(
  ctx: BaseAudioContext,
  t: number,
  freq: number,
  dur: number,
  opts: NoteOpts = {},
): void {
  const { type = 'sine', gain = 0.18, attack = 0.012 } = opts;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(ctx.destination);
  o.start(t);
  o.stop(t + dur + 0.02);
}

/** A bell: a fundamental with a quieter, faster-fading overtone. */
export function bell(
  ctx: BaseAudioContext,
  t: number,
  freq: number,
  dur: number,
  gain: number,
): void {
  note(ctx, t, freq, dur, { gain });
  note(ctx, t, freq * 2.76, dur * 0.4, { gain: gain * 0.25 });
}

/** A marimba: a warm triangle body with a short, quiet strike on top. */
export function mallet(
  ctx: BaseAudioContext,
  t: number,
  freq: number,
  dur: number,
  gain: number,
): void {
  note(ctx, t, freq, dur, { type: 'triangle', gain, attack: 0.004 });
  note(ctx, t, freq * 4, 0.06, { gain: gain * 0.2, attack: 0.002 });
}

const C5 = 523.25;
const E5 = 659.25;
const G5 = 783.99;
const A4 = 440;

export const CALL_SOUNDS: Record<CallSoundName, CallSoundSpec> = {
  // Connecting A: a soft single-note pulse.
  connecting: {
    loop: true,
    draw: (c, t) => {
      for (let i = 0; i < 3; i++) note(c, t + i * 0.8, A4, 0.35, { gain: 0.1 });
      return 2.4;
    },
  },
  // Connected A: a short rising two-note.
  connected: {
    loop: false,
    draw: (c, t) => {
      note(c, t, C5, 0.18);
      note(c, t + 0.13, G5, 0.3);
      return 0.5;
    },
  },
  // Passed to the agent: one soft, low note that swells and fades, not a tick.
  'passed-to-agent': {
    loop: false,
    draw: (c, t) => {
      note(c, t, 196, 0.6, { gain: 0.12, attack: 0.15 });
      return 0.65;
    },
  },
  // Reconnecting F: a muted two-tone, like a line searching, then quiet: one every
  // RECONNECTING_EVERY_S, a reminder rather than a constant sound.
  reconnecting: {
    loop: true,
    draw: (c, t) => {
      note(c, t, 600, 0.12, { type: 'square', gain: 0.03 });
      note(c, t + 0.15, 600, 0.12, { type: 'square', gain: 0.03 });
      return RECONNECTING_EVERY_S;
    },
  },
  // Reconnected A: the connected sound.
  reconnected: {
    loop: false,
    draw: (c, t) => {
      note(c, t, C5, 0.18);
      note(c, t + 0.13, G5, 0.3);
      return 0.5;
    },
  },
  // Paused B: two soft descending notes.
  paused: {
    loop: false,
    draw: (c, t) => {
      note(c, t, E5, 0.2, { gain: 0.09 });
      note(c, t + 0.18, C5, 0.35, { gain: 0.09 });
      return 0.6;
    },
  },
  // Ended A: a descending three-note.
  ended: {
    loop: false,
    draw: (c, t) => {
      note(c, t, G5, 0.18);
      note(c, t + 0.15, E5, 0.18);
      note(c, t + 0.3, C5, 0.4);
      return 0.75;
    },
  },
  // Agent calling you: a four-note marimba roll, repeated while it rings. The
  // phone's incoming-call notification rings with the same sound
  // (design/notification-sounds, Incoming call C).
  'agent-calling': {
    loop: true,
    draw: (c, t) => {
      [C5, E5, G5, C5 * 2].forEach((f, i) => mallet(c, t + i * 0.09, f, 0.4, 0.15));
      return 1.1;
    },
  },
  // Agent working (direct calls): one soft, low, warm pulse every five seconds,
  // a slow swell of a fifth (A3 and E4) that fades away again. No attack, no
  // high notes, about a fifth of the loudness of the other cues.
  'agent-working': {
    loop: true,
    draw: (c, t) => {
      note(c, t, 220, 2.4, { gain: 0.022, attack: 0.9 });
      note(c, t, 329.63, 2.4, { gain: 0.012, attack: 1.0 });
      return 5;
    },
  },
  // Switched-over: a provider's session limit ended its session and the call
  // went on in a new one. Two soft triangle notes, a rising fourth, unlike the
  // connected sound because the call never dropped.
  switched: {
    loop: false,
    draw: (c, t) => {
      note(c, t, A4, 0.14, { type: 'triangle', gain: 0.1 });
      note(c, t + 0.12, 587.33, 0.3, { type: 'triangle', gain: 0.1 });
      return 0.5;
    },
  },
  // Something went wrong: two soft notes falling a minor third (D5, B4), a
  // gentle "oh-oh" rather than an alarm. Not one of the designed state sounds,
  // but the same on every surface all the same.
  failed: {
    loop: false,
    draw: (c, t) => {
      note(c, t, 587.33, 0.24, { gain: 0.09, attack: 0.03 });
      note(c, t + 0.2, 493.88, 0.45, { gain: 0.09, attack: 0.03 });
      return 0.7;
    },
  },
};

export const CALL_SOUND_NAMES = Object.keys(CALL_SOUNDS) as CallSoundName[];

/**
 * How much louder every sound is rendered than it is drawn: the loudest the
 * volume setting can play them. At the default volume (a third) they sound as
 * they did before there was a setting.
 */
export const CALL_SOUND_RENDER_GAIN = 3;

/**
 * Render one sound (one cycle of a looping one) to samples, at the loudest the
 * volume setting allows. The length is exactly the sound's own, so a looped
 * buffer repeats at the design's spacing.
 */
export async function renderCallSound(
  name: CallSoundName,
  sampleRate: number,
  Offline: typeof OfflineAudioContext = OfflineAudioContext,
): Promise<AudioBuffer> {
  const spec = CALL_SOUNDS[name];
  // Measure the length on a throwaway context: draw() only says it once drawn.
  const probe = new Offline(1, 1, sampleRate);
  const seconds = spec.draw(probe, 0);
  const ctx = new Offline(1, Math.ceil(seconds * sampleRate), sampleRate);
  spec.draw(ctx, 0);
  const buffer = await ctx.startRendering();
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i]! *= CALL_SOUND_RENDER_GAIN;
  return buffer;
}
