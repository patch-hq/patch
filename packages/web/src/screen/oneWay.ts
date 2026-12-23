// A one-way call (spec/16 § Screens): the user talks, the chat answers in text.
// The microphone stays open; each time they pause, what they said goes to the
// chat as a message and the next words are already being recorded. Nothing is
// spoken back. It runs on dictation, so it uses the account's dictation engine.

import type { VoiceRecording } from '../lib/voiceRecorder.js';
import type { Dictation, DictationHooks } from './dictation.js';

/** A pause this long after the last new word ends what is being said. */
export const PAUSE_MS = 2_000;
/** With nothing said for this long the call ends itself: an open microphone costs money. */
export const QUIET_END_MS = 10 * 60_000;

export interface OneWayDeps {
  record(): Promise<VoiceRecording>;
  dictate(hooks: DictationHooks, rec: VoiceRecording): Promise<Dictation>;
  send(text: string): void;
  /** The words or the state changed. */
  changed(): void;
  /** It has ended by itself: `error` says why when something went wrong, null after a long quiet. */
  ended(error: Error | null): void;
}

export class OneWayCall {
  readonly startedAt = Date.now();
  words = '';
  muted = false;
  private over = false;
  private rec: VoiceRecording | null = null;
  private live: Dictation | null = null;
  private pause: ReturnType<typeof setTimeout> | undefined;
  private quiet: ReturnType<typeof setTimeout> | undefined;
  /** Bumped when what is being listened to is replaced; late words of an earlier one are dropped. */
  private turn = 0;

  constructor(private readonly deps: OneWayDeps) {
    void this.listen();
  }

  setMuted(muted: boolean): void {
    if (this.over || muted === this.muted) return;
    this.muted = muted;
    if (muted) this.drop();
    else void this.listen();
    this.deps.changed();
  }

  end(): void {
    this.over = true;
    this.drop();
  }

  /** Stop listening and forget what was not yet sent. */
  private drop(): void {
    this.turn += 1;
    clearTimeout(this.pause);
    clearTimeout(this.quiet);
    this.words = '';
    this.live?.cancel();
    this.rec?.cancel();
    this.live = null;
    this.rec = null;
  }

  private fail(e: unknown): void {
    if (this.over) return;
    this.end();
    this.deps.ended(e instanceof Error ? e : new Error(String(e)));
  }

  /** Listen for the next thing said. `after` is the last one still being written out. */
  private async listen(after: Promise<void> = Promise.resolve()): Promise<void> {
    const turn = ++this.turn;
    const stale = (): boolean => this.over || turn !== this.turn;
    clearTimeout(this.quiet);
    this.quiet = setTimeout(() => {
      this.end();
      this.deps.ended(null);
    }, QUIET_END_MS);
    try {
      // Record at once and hold the audio: the engine takes one session at a time,
      // and what is said while the last one finishes is replayed to the next.
      const rec = await this.deps.record();
      if (stale()) return rec.cancel();
      this.rec = rec;
      await after;
      if (stale()) return;
      const live = await this.deps.dictate(
        {
          onPartial: (words) => {
            if (stale() || words === this.words) return;
            this.words = words;
            clearTimeout(this.pause);
            if (words.trim() !== '') this.pause = setTimeout(() => this.commit(), PAUSE_MS);
            this.deps.changed();
          },
          onError: (m) => {
            if (!stale()) this.fail(new Error(m));
          },
        },
        rec,
      );
      if (stale()) return live.cancel();
      this.live = live;
    } catch (e) {
      if (!stale()) this.fail(e);
    }
  }

  private commit(): void {
    const said = this.live;
    if (said === null) {
      // Words came before the session reported itself open; try again shortly.
      this.pause = setTimeout(() => this.commit(), PAUSE_MS);
      return;
    }
    this.live = null;
    this.rec = null;
    const sent = said.finish().then((text) => {
      if (text !== '' && !this.over) this.deps.send(text);
    });
    sent.catch((e: unknown) => this.fail(e));
    void this.listen(sent.catch(() => undefined));
    this.words = '';
    this.deps.changed();
  }
}
