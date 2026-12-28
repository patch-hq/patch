// The replies of one call as the user hears them: the one being spoken and the
// one before it, which is over for the provider and may still be playing on the
// surface. Every voice agent engine keeps these two; this is the one copy.

import { SpokenReply, unspokenOf } from './spokenReply.js';
import type { VoiceTurnWriter } from './voice-session-like.js';

/** A reply the user cut off, and how much of it they heard. */
export interface ReplyCut {
  heardMs: number;
  audioMs: number;
  /** It was the reply still being generated, not the one before it. */
  wasCurrent: boolean;
}

export class ReplyLine {
  private reply?: SpokenReply;
  private previous?: SpokenReply;

  constructor(
    private readonly begin: () => VoiceTurnWriter,
    private readonly onCut: (cut: ReplyCut) => void,
    private readonly now?: () => number,
    /** A reply with audio in it is complete; it may still be playing. */
    private readonly onEnd?: () => void,
  ) {}

  /** The reply being generated now, begun on its first words or audio. */
  spoken(): SpokenReply {
    this.reply ??= new SpokenReply(this.begin, this.now);
    return this.reply;
  }

  /** Nothing more of the reply is coming; its message is complete unless the user cuts it. False: no reply was open. */
  finish(): boolean {
    if (!this.reply) return false;
    this.reply.end();
    this.previous = this.reply;
    this.reply = undefined;
    if (this.previous.audioMs() > 0) this.onEnd?.();
    return true;
  }

  /** Reply audio has reached the surface, or the last reply is still playing there. */
  audible(): boolean {
    return (this.reply?.audioMs() ?? 0) > 0 || this.playing();
  }

  /** The reply before the current one is still playing on the surface. */
  playing(): boolean {
    return this.previous?.playing() === true;
  }

  /** Any reply, the current one or the one before it, is still playing on the surface. */
  anyPlaying(): boolean {
    return this.reply?.playing() === true || this.playing();
  }

  leftMs(): number {
    return Math.max(this.reply?.leftMs() ?? 0, this.previous?.leftMs() ?? 0);
  }

  unspoken(): string {
    return unspokenOf(this.previous, this.reply);
  }

  /** The user spoke over it: the message keeps what was heard. Null when nothing was left to cut. */
  cut(): ReplyCut | null {
    const wasCurrent = this.reply !== undefined;
    const target = this.reply ?? this.previous;
    this.reply = undefined;
    this.previous = undefined;
    const heardMs = target?.cut() ?? null;
    if (target === undefined || heardMs === null) return null;
    const cut = { heardMs, audioMs: target.audioMs(), wasCurrent };
    this.onCut(cut);
    return cut;
  }

  /**
   * The user spoke over it and the provider says what was heard: the surface stops
   * playing, and the message waits for `cutAs`. Returns the reply to wait on, null
   * when nothing was left to cut.
   */
  stop(): SpokenReply | null {
    const wasCurrent = this.reply !== undefined;
    const target = this.reply ?? this.previous;
    this.reply = undefined;
    this.previous = undefined;
    const heardMs = target?.stop() ?? null;
    if (target === undefined || heardMs === null) return null;
    this.onCut({ heardMs, audioMs: target.audioMs(), wasCurrent });
    return target;
  }

  /** The call is closing: both messages are final as they stand. */
  flush(): void {
    this.reply?.flush();
    this.previous?.flush();
  }
}
