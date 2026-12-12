// One reply of a voice agent as the user hears it (spec/07 § Barge-in), the
// same on every provider.
//
// The reply is one message in the chat from its first word: it is written then
// and changed in place as more words arrive. A provider streams a reply's audio
// far faster than it plays, so the message's text is only what has been heard
// so far, taken from how much of the audio has played (real time from the
// reply's first audio chunk); the words not yet said ride beside it as the
// writer's `unspoken` part, for a surface to show greyed. When the user cuts in
// the message is cut back to what they heard, in the same message at the same
// place, and the part never said stays as `unspoken`. Where the provider says
// what was heard (`cutAs`) that is the text; otherwise it is taken from the
// audio played (`cut`).

import type { VoiceTurnWriter } from './voice-session-like.js';
import { splitHeard } from './voiceAgent.js';

/** Audio from every voice agent provider reaches the surface as 24 kHz PCM. */
const SAMPLES_PER_MS = 24;

/** How often the heard part of a reply still playing is brought up to date. */
const PROGRESS_MS = 250;

/** What a reply ends in when the user cut it off. */
const CUT_MARK = '…';

/** The text of a reply the user cut off: what was heard, marked as cut. */
export function cutText(heard: string): string {
  const kept = heard
    .trimEnd()
    .replace(/(…|\.\.\.)$/, '')
    .trimEnd();
  return `${kept}${CUT_MARK}`;
}

/**
 * What follows `heard` in `words`: the part of a reply a provider's account of
 * what was heard does not reach. Empty when `heard` is not a start of `words`
 * (spacing apart), so nothing is claimed about words that cannot be matched.
 */
export function unspokenAfter(words: string, heard: string): string {
  const h = heard.replace(/(…|\.\.\.)$/, '').trimEnd();
  let i = 0;
  for (let j = 0; j < h.length; j++) {
    if (/\s/.test(h[j]!)) continue;
    while (i < words.length && /\s/.test(words[i]!)) i++;
    if (i >= words.length || words[i] !== h[j]) return '';
    i++;
  }
  return words.slice(i);
}

/**
 * The words from the start of the sentence the surface was saying when it had
 * said `heard`: a call moved mid-reply says that sentence again, whole, so
 * nothing is skipped (spec/07 § A call can move between devices).
 */
export function fromSentenceStart(words: string, heard: string): string {
  // One character past what was heard, so a sentence heard to its full stop counts as said.
  const said = words.slice(0, heard.length + 1);
  let start = 0;
  for (const m of said.matchAll(/[.!?]["')\]]*\s+|\n+/g)) start = m.index + m[0].length;
  return words.slice(start).trim();
}

/** What the surface has still to say of these replies, oldest first, each from the sentence it was in. */
export function unspokenOf(...replies: (SpokenReply | undefined)[]): string {
  return replies
    .map((r) => r?.unspoken() ?? '')
    .filter((words) => words !== '')
    .join(' ');
}

export class SpokenReply {
  private readonly begin: () => VoiceTurnWriter;
  /** Begun on the reply's first words: audio alone writes nothing into the chat. */
  private writer?: VoiceTurnWriter;
  private readonly now: () => number;
  private words = '';
  private firstAudioAt = 0;
  private samples = 0;
  private ended = false;
  /** The user cut in: the surface is no longer playing it. */
  private stopped = false;
  /** Its text is final: nothing may change the message any more. */
  private closed = false;
  /** Cut off before any of its text arrived: how much of its audio was heard. */
  private cutAt?: number;
  /** How long had been heard when the user cut in; fixed from then on. */
  private heardAt?: number;
  /** How much of the words was last shown as heard: it only grows while playing. */
  private shown = 0;
  private timer?: ReturnType<typeof setInterval>;

  constructor(begin: () => VoiceTurnWriter, now: () => number = Date.now) {
    this.begin = begin;
    this.now = now;
  }

  /** More of the reply's words, exactly as the provider gave them. */
  append(more: string): void {
    if (this.closed) return;
    this.words += more;
    // The words of a reply already cut off, arriving late: keep what was heard.
    if (this.cutAt !== undefined) {
      const { heard, rest } = splitHeard(this.words, this.cutAt, this.audioMs());
      this.settle(heard, rest);
      return;
    }
    this.show();
    this.startProgress();
  }

  /** The reply's words so far. */
  text(): string {
    return this.words;
  }

  /** Some of the reply's words have arrived. */
  hasText(): boolean {
    return this.words !== '';
  }

  /** More of the reply's audio went to the surface. */
  audio(samples: number): void {
    if (this.firstAudioAt === 0) this.firstAudioAt = this.now();
    this.samples += samples;
  }

  audioMs(): number {
    return this.samples / SAMPLES_PER_MS;
  }

  /** How long the reply has been playing, up to its whole length. */
  heardMs(): number {
    if (this.heardAt !== undefined) return this.heardAt;
    if (this.firstAudioAt === 0) return 0;
    return Math.min(this.audioMs(), this.now() - this.firstAudioAt);
  }

  /** How long the surface has still to play of it. */
  leftMs(): number {
    return this.stopped || this.firstAudioAt === 0 ? 0 : this.audioMs() - this.heardMs();
  }

  /** The surface is still playing it. */
  playing(): boolean {
    return !this.stopped && this.firstAudioAt !== 0 && this.heardMs() < this.audioMs();
  }

  /**
   * What the surface has still to say, from the start of the sentence it is in,
   * while it is still playing the reply; none once it was cut or has played out.
   */
  unspoken(): string {
    if (this.closed || this.stopped) return '';
    const { heard, rest } = this.split();
    return rest.trim() === '' ? '' : fromSentenceStart(this.words, heard);
  }

  /** Nothing more of the reply is coming from the provider. */
  end(): void {
    if (this.ended || this.closed) return;
    this.ended = true;
    // Its audio may still be playing: the words not yet said stay greyed until
    // they are, and the message is final once the last of them has been.
    this.progress();
  }

  /**
   * The user cut in and the provider does not say what was heard: the message
   * is cut at the part of the text that matches the audio played. Returns how
   * long that was; null when the reply had already played out.
   */
  cut(): number | null {
    const heard = this.stop();
    if (heard === null) return null;
    // Its words have not arrived yet: cut them, as far as heard, when they do.
    if (this.words === '' && this.firstAudioAt !== 0) this.cutAt = heard;
    else {
      const { heard: said, rest } = splitHeard(this.words, heard, this.audioMs());
      this.settle(said, rest);
    }
    return heard;
  }

  /**
   * The user cut in. The surface stops playing it; what the message becomes is
   * set by `cutAs`, once the provider's account of what was heard is in.
   * Returns how long was heard; null when the reply had already played out.
   */
  stop(): number | null {
    if (this.closed) return null;
    const heard = this.heardMs();
    if (this.firstAudioAt !== 0 && heard >= this.audioMs() && this.ended) {
      this.settle(this.words, '', false);
      return null;
    }
    this.stopped = true;
    this.heardAt = heard;
    this.stopProgress();
    return heard;
  }

  /**
   * The message becomes what the user heard of it, marked as cut; the rest of
   * the words stay beside it, unspoken.
   */
  cutAs(heard: string): void {
    if (this.closed) return;
    this.stopped = true;
    this.settle(heard, unspokenAfter(this.words, heard));
  }

  /** Nothing more will change it (the call is closing, or a new turn has begun). */
  flush(): void {
    if (this.closed) return;
    const { heard, rest } = this.split();
    this.settle(heard, rest, rest !== '');
  }

  /** The words heard so far and the words still to be said. */
  private split(): { heard: string; rest: string } {
    // No audio yet: the words wait to be said, unless no audio is coming.
    if (this.firstAudioAt === 0 && !this.stopped) {
      return this.ended ? { heard: this.words, rest: '' } : { heard: '', rest: this.words };
    }
    const { heard, rest } = splitHeard(this.words, this.heardMs(), this.audioMs());
    // What was shown as heard stays heard while it plays on.
    if (!this.stopped && heard.length < this.shown) {
      return { heard: this.words.slice(0, this.shown), rest: this.words.slice(this.shown) };
    }
    return { heard, rest };
  }

  /** Write the message as it stands: heard part in the text, the rest unspoken. */
  private show(): void {
    const { heard, rest } = this.split();
    this.shown = heard.length;
    this.writer ??= this.begin();
    this.writer.set(heard, rest);
  }

  /** The words are in and the audio may still be playing: close once it has played out. */
  private progress(): void {
    if (this.closed) return;
    if (this.ended && !this.stopped && !this.playing()) {
      this.settle(this.words, '', false);
      return;
    }
    if (this.writer) this.show();
  }

  private startProgress(): void {
    if (this.timer || this.closed || this.stopped) return;
    this.timer = setInterval(() => this.progress(), PROGRESS_MS);
    this.timer.unref?.();
  }

  private stopProgress(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** The message is final: `heard` is what was said (marked as cut when words remain), `rest` what was not. */
  private settle(heard: string, rest: string, marked = true): void {
    this.closed = true;
    this.stopProgress();
    this.words = marked ? cutText(heard) : heard;
    // Audio alone writes nothing into the chat.
    if (!this.writer && this.words === '') return;
    this.writer ??= this.begin();
    this.writer.set(this.words, rest);
    this.writer.finish();
  }
}
