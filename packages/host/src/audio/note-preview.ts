// The live words of a voice NOTE (dictation) on an engine that cannot stream
// (spec/07 § Live transcript): Groq, the host's Whisper sidecar or Parakeet
// read a clip and answer, so the preview is made by reading the audio again as
// it grows. The final transcript is not this module's business (the whole clip
// is read once when the user stops); this only decides what the user watches
// while they talk.
//
// The preview is SETTLED words followed by a TAIL. The tail is the latest read
// of everything said since the settled words end, up to the moment it was
// asked for; each new read replaces it. When the speaker pauses (the VAD calls
// the phrase over) the tail is settled: kept as it is if its read already
// reached the end of the speech, or read once more to the end if not. So:
//
//   - Every read moves the live words on AND finishes any sentence the last one
//     stopped short of, in one request. A backend with a request quota (Groq)
//     spends each of its few reads on the newest words, rather than a whole
//     read per sentence to tidy up words the user has already moved past.
//   - Nothing said is ever left out of the preview: a stretch is only settled
//     by a read that reached its end. A read the backend refuses (its partial
//     quota is spent) is asked again on a later frame, never dropped.
//   - Speech starts a little BEFORE the VAD heard it (PREROLL): the VAD only
//     fires once speech is under way, and the first word would be cut.
//   - One read is in flight at a time: the backend answers in order and the
//     final never queues behind more than one pass.

import type { Logger } from 'pino';
import type { WhisperBackend } from './whisper.js';

const SAMPLE_RATE = 16000;
/** Audio kept before the VAD's start, so a phrase's first word is whole. */
const PREROLL_SAMPLES = Math.round(0.4 * SAMPLE_RATE);
/** Don't read less than this (0.5 s): there is nothing to say yet. */
const MIN_READ_SAMPLES = SAMPLE_RATE / 2;
/** New audio between two reads of the tail while the user talks (1 s). */
const DEFAULT_STEP_SAMPLES = SAMPLE_RATE;
/**
 * A read reached the end of the speech if it got this close to where the VAD
 * called it over: the VAD only calls it after half a second of quiet.
 */
const SETTLED_SLACK_SAMPLES = Math.round(0.4 * SAMPLE_RATE);
/**
 * Past this much unsettled audio, the finished phrases in it are settled on
 * their own, so a speaker who never pauses long does not make every read
 * longer than the last.
 */
const MAX_TAIL_SAMPLES = 20 * SAMPLE_RATE;
/** A phrase this long without a pause is ended where it is. */
const MAX_PHRASE_SAMPLES = 25 * SAMPLE_RATE;
/** After the backend refuses a read for quota, ask again once this much more audio is in (0.25 s). */
const REFUSED_RETRY_SAMPLES = SAMPLE_RATE / 4;
/** Audio held for reading. Past this the oldest goes. */
const MAX_KEPT_SAMPLES = 30 * 60 * SAMPLE_RATE;

export interface NotePreviewDeps {
  whisper: WhisperBackend;
  logger: Logger;
  sessionId: string;
  /** Paint the whole dictation so far. */
  send(text: string): void;
  /** The session is still listening; a read that lands after is not shown. */
  isLive(): boolean;
  /** The backend's spacing between reads, if it has its own. */
  stepSamples?: number;
  /**
   * The backend reads clips, so the preview is made by reading again. False
   * for a backend that streams its own words (`streamed`).
   */
  reread: boolean;
}

interface Read {
  from: number;
  to: number;
  /** `settle`: the read ends where speech ended, and its words become settled. */
  kind: 'tail' | 'settle';
}

export class NotePreview {
  private readonly deps: NotePreviewDeps;
  private readonly kept: Int16Array[] = [];
  private keptSamples = 0;
  private droppedSamples = 0;
  /** Words that will not change again. */
  private readonly settled: string[] = [];
  /** Where the settled words end and the tail begins; null before any speech. */
  private from: number | null = null;
  /** The latest read of the tail, and how far it reached. */
  private tail: { text: string; to: number } | null = null;
  /** How far the last read of the tail that was asked for reaches. */
  private asked = 0;
  /** The phrase being spoken: where it started. */
  private openStart: number | null = null;
  /** Where the latest phrase started, spoken or finished. */
  private latestStart: number | null = null;
  /** Where the last finished phrase ended. */
  private lastEnd = 0;
  private inFlight = false;
  /** A read failed (not for quota): nothing more is asked until the next phrase. */
  private failed = false;
  /** Session offset before which a refused read is not asked again. */
  private retryAt = 0;
  private lastSent = '';

  constructor(deps: NotePreviewDeps) {
    this.deps = deps;
  }

  /** Samples received so far. */
  private get now(): number {
    return this.droppedSamples + this.keptSamples;
  }

  /** The VAD heard speech begin, in the frame about to be pushed. */
  speechStart(): void {
    if (this.openStart !== null) return;
    const start = Math.max(this.lastEnd, this.from ?? 0, this.now - PREROLL_SAMPLES);
    this.openStart = start;
    this.latestStart = start;
    if (this.from === null) this.from = start;
    this.failed = false;
  }

  /** The VAD heard the speech stop. */
  speechEnd(): void {
    if (this.openStart === null) return;
    this.openStart = null;
    this.lastEnd = this.now;
    this.pump();
  }

  /** One mic frame (the caller's buffer is copied). */
  push(pcm: Int16Array): void {
    this.kept.push(pcm.slice());
    this.keptSamples += pcm.length;
    while (this.keptSamples > MAX_KEPT_SAMPLES && this.kept.length > 1) {
      const gone = this.kept.shift()!;
      this.keptSamples -= gone.length;
      this.droppedSamples += gone.length;
    }
    if (this.openStart !== null && this.now - this.openStart >= MAX_PHRASE_SAMPLES) {
      this.speechEnd();
      this.speechStart();
    }
    this.pump();
  }

  /**
   * A streaming backend's words for the latest phrase (they can land just
   * after the VAD has called it over; the caller drops a stream's words once
   * the next phrase has begun).
   */
  streamed(text: string): void {
    if (this.latestStart === null || this.from === null) return;
    if (this.latestStart > this.from) {
      // A new phrase: what was streamed for the last one stands.
      this.settleTail(this.latestStart);
    }
    this.tail = { text: text.trim(), to: this.now };
    this.emit();
  }

  /** The words so far, as painted. */
  text(): string {
    return [...this.settled, this.tail?.text ?? '']
      .map((t) => t.trim())
      .filter((t) => t.length > 0)
      .join(' ');
  }

  /** Settle the tail as it stands: its read reached the end of the speech. */
  private settleTail(at: number): void {
    if (this.tail?.text) this.settled.push(this.tail.text);
    this.tail = null;
    this.from = at;
  }

  /** What to read next, if anything. */
  private next(): Read | null {
    const from = this.from;
    if (from === null || this.failed) return null;
    if (this.openStart === null) {
      // A pause: everything said so far has finished.
      if (this.lastEnd <= from) return null;
      if (this.tail && this.tail.to >= this.lastEnd - SETTLED_SLACK_SAMPLES) {
        this.settleTail(this.lastEnd);
        this.emit();
        return null;
      }
      if (this.lastEnd - from < MIN_READ_SAMPLES) return null;
      return { from, to: this.lastEnd, kind: 'settle' };
    }
    // Talking. A long run with only short pauses settles what has finished
    // first. The tail covers that and more and cannot be split, so the
    // finished part is read on its own.
    if (this.now - from > MAX_TAIL_SAMPLES && this.lastEnd > from) {
      return { from, to: this.lastEnd, kind: 'settle' };
    }
    const to = this.now;
    if (to - from < MIN_READ_SAMPLES) return null;
    const step = this.deps.stepSamples ?? DEFAULT_STEP_SAMPLES;
    if (this.asked > from && to - this.asked < step) return null;
    return { from, to, kind: 'tail' };
  }

  private pump(): void {
    if (!this.deps.reread || this.inFlight || !this.deps.isLive()) return;
    if (this.now < this.retryAt) return;
    const read = this.next();
    if (!read) return;
    const pcm = this.cut(read.from, read.to);
    if (pcm === null) {
      // Its audio has been dropped off the front (a dictation past half an hour): it stays as shown.
      this.settleTail(read.to);
      return;
    }
    const askedBefore = this.asked;
    if (read.kind === 'tail') this.asked = read.to;
    this.inFlight = true;
    this.deps.whisper.transcribe(pcm, { priority: 'partial' }).then(
      (text) => this.landed(read, text.trim()),
      (err: Error) => {
        this.inFlight = false;
        if (err.name === 'PartialBudgetExhaustedError') {
          // Not a fault: the backend keeps quota back for the final. The read
          // is asked again on a later frame, as soon as the quota allows.
          this.asked = askedBefore;
          this.retryAt = this.now + REFUSED_RETRY_SAMPLES;
          return;
        }
        // A real failure: the words shown stand, and nothing more is asked
        // until the next phrase. The final reads the whole clip and reports a
        // broken backend itself.
        this.failed = true;
        this.deps.logger.error(
          { sessionId: this.deps.sessionId, err: err.message },
          'voice-session: live read of a dictation failed; the words shown stand',
        );
      },
    );
  }

  private landed(read: Read, text: string): void {
    this.inFlight = false;
    if (!this.deps.isLive() || read.from !== this.from) return;
    if (read.kind === 'settle') {
      if (text) this.settled.push(text);
      this.tail = null;
      this.from = read.to;
      this.asked = read.to;
    } else if (!this.tail || read.to >= this.tail.to) {
      this.tail = { text, to: read.to };
    }
    this.emit();
    this.pump();
  }

  private emit(): void {
    const text = this.text();
    if (text.length === 0 || text === this.lastSent) return;
    this.lastSent = text;
    this.deps.send(text);
  }

  /** The kept audio between two session offsets, or null when it has been dropped. */
  private cut(from: number, to: number): Int16Array | null {
    const a = from - this.droppedSamples;
    const b = Math.min(to, this.now) - this.droppedSamples;
    if (a < 0 || b <= a) return null;
    const out = new Int16Array(b - a);
    let pos = 0;
    let written = 0;
    for (const chunk of this.kept) {
      const cStart = pos;
      const cEnd = pos + chunk.length;
      pos = cEnd;
      if (cEnd <= a) continue;
      if (cStart >= b) break;
      const s = Math.max(a, cStart) - cStart;
      const e = Math.min(b, cEnd) - cStart;
      out.set(chunk.subarray(s, e), written);
      written += e - s;
    }
    return out;
  }
}
