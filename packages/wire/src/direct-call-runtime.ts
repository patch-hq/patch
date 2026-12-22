// The direct call itself (spec/07 § Direct calls), the same on every surface.
//
// The surface feeds it the microphone and tells it what the chat agent is
// doing; it cuts the speech into utterances, asks Smart Turn at each short
// pause whether the speaker has finished, reads each finished utterance with
// the device's speech-to-text engine, sends the words as the user's turn
// strictly in the order spoken, and reads the agent's reply aloud piece by piece
// with the device's text-to-speech engine. Speech while a reply is being read
// stops the reading (barge-in).
//
// Every surface implements the same three engine interfaces — speech to text,
// text to speech, turn detection — whether the engine runs on the device or in
// the cloud through the chat's host; nothing here knows which.
//
// NO FALLBACK: an engine that fails is reported naming it, the call stays open,
// and nothing is answered by another engine. The person may not be looking at
// the screen, so every failure is also handed to the surface to be said.

import { createVadSegmenter, type Utterance } from './vad-segmenter.js';
import {
  DEFAULT_INTERRUPT_MIN_SPEECH_MS,
  DEFAULT_MIN_SPEECH_MS,
  DEFAULT_PAUSE_MS,
  DEFAULT_TURN_END_QUIET_MS,
  DEFAULT_VAD_THRESHOLD,
  SILERO_WINDOW,
} from './silero-vad.js';
import {
  completeSentencesEnd,
  speakablePiecesAt,
  STT_ENGINE_LABEL,
  TTS_ENGINE_LABEL,
  type CloudSttEngine,
  type CloudTtsEngine,
  type DirectTtsSound,
  type ResolvedDirectCall,
} from './direct-call.js';
import type { LiveCallCost } from './audio.js';
import { TURN_COMPLETE } from './smart-turn.js';
import type { FluxEvent, FluxParams } from './flux.js';

export const DIRECT_CALL_SAMPLE_RATE = 16000;

/** A cloud engine's refusal in a few plain words, and how long until asking again is worth it. */
export class EngineError extends Error {
  constructor(
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

/** An utterance whose engine says to ask again within this long is held and asked again. */
export const RETRY_WITHIN_MS = 20_000;

/** Reads one finished utterance (16 kHz mono PCM16). */
export interface DirectSpeechToText {
  /** How the engine is named on the call bar (`Parakeet`, `Groq Whisper`). */
  readonly label: string;
  transcribe(pcm: Int16Array): Promise<string>;
}

/** One piece of a reply, made and ready to play. */
export interface PreparedSpeech {
  /** Plays it; resolves when it has finished or been stopped. */
  play(): Promise<void>;
  /** Stops it now (barge-in, hang-up). Idempotent. */
  stop(): void;
  /**
   * Resolves with the piece's whole audio length in ms once all of it is in
   * (never rejects). `play()` is expected to settle within that plus
   * `PLAY_MARGIN_MS`; a piece that does not say is not bounded.
   */
  audioMs?: Promise<number>;
}

/** How far past its audio a piece may take to finish playing before it is a failure. */
export const PLAY_MARGIN_MS = 5000;

/** Speaks text on the device. */
export interface DirectTextToSpeech {
  readonly label: string;
  /** Make one piece; the next piece is made while this one plays. */
  prepare(text: string): Promise<PreparedSpeech>;
}

/** Smart Turn run on the device: the probability the speaker has finished. */
export interface DirectTurnDetector {
  readonly label: string;
  probability(pcm: Int16Array): Promise<number>;
}

/** Silero VAD run on the device: whether each 512-sample window of the microphone is speech. */
export interface DirectVad {
  readonly label: string;
  /** The speech probability of the next window (512 samples, 16 kHz mono PCM16) of the stream. */
  probability(window: Int16Array): Promise<number>;
  /** Forget the stream so far. */
  reset(): void;
  /** This stream is finished; its state is released. */
  close?(): void;
}

/**
 * A streaming engine that hears the whole call and ends each turn itself (Deepgram
 * Flux, spec/07 § Direct calls). It replaces speech detection, turn detection and
 * the per-utterance transcription: the microphone is pushed to it as it arrives,
 * and its events say when a turn starts, what is being said and when it has ended.
 */
export interface DirectStreamingStt {
  readonly label: string;
  /** Open a stream. Audio pushed before it is ready is held and sent when it is. */
  open(handlers: {
    onEvent(e: FluxEvent): void;
    /**
     * The stream is over without being asked to close: why, and whether trying again
     * can help (a dropped connection) or not (no key, no credit).
     */
    onClosed(error: Error, retryable: boolean): void;
  }): { push(pcm: Int16Array): void; close(): void };
}

export interface DirectCallEngines {
  stt: DirectSpeechToText;
  tts: DirectTextToSpeech;
  turn: DirectTurnDetector;
  vad: DirectVad;
}

/** A call on a streaming engine: it replaces the speech, turn and transcription engines of `DirectCallEngines`. */
export interface DirectStreamingCallEngines {
  flux: DirectStreamingStt;
  tts: DirectTextToSpeech;
}

export interface DirectCallOptions {
  /** Send the words as the user's turn, tagged voice; mid-turn it queues. */
  sendTurn(text: string): Promise<void>;
  /**
   * Smart Turn's probability at or above which the speaker has finished
   * (`directCallTurnComplete`). Smart Turn alone ends a turn: it is asked each
   * time Silero reports speech has stopped, and a lower answer keeps listening.
   */
  turnComplete?: number;
  /** Silero's speech probability at or above which the microphone is speech (`directCallVadThreshold`). */
  vadThreshold?: number;
  /** Speech shorter than this is not an utterance (`directCallMinSpeechMs`). */
  minSpeechMs?: number;
  /** Speech this long while a reply is read stops it (`directCallInterruptMinSpeechMs`). */
  interruptMinSpeechMs?: number;
  /** This much quiet ends the turn whatever Smart Turn says (`directCallTurnEndQuietMs`). */
  turnEndQuietMs?: number;
  /** This much quiet after speech before Smart Turn is first asked (`directCallPauseMs`). */
  pauseMs?: number;
  /** Speech under way has stopped only this far below the threshold (`directCallEndBand`). */
  endBand?: number;
  /**
   * Where to start reading (spec/07 § A call can move between devices): the
   * device the call moved from was reading message `seq` from `offset`, the
   * start of the sentence it was saying. Messages before it are not read.
   */
  readFrom?: ReadingAt;
  /**
   * Where reading would carry on from, each time it changes: the start of the
   * piece now playing, or of the next one queued, or the end of what has been
   * read. The device tells the call's host, so a move picks up from there.
   */
  onReading?: (at: ReadingAt) => void;
  /** Clock for the agent-working timer (tests). */
  now?: () => number;
  /** Waits before a dropped streaming engine is opened again, per attempt (tests). */
  reconnectDelayMs?: (attempt: number) => number;
  /**
   * One line per stage of a turn, with how long it took: reading the words,
   * sending them, the reply's first text, each piece made, the first sound.
   * For finding where a slow call spends its time.
   */
  onTiming?: (line: string) => void;
  /**
   * The agent-working sound should be on (true) or off (false) (spec/07 § Call
   * sounds). The call decides it from its own line, so a surface plays the sound
   * from this and from nothing else it keeps about the call. Said once per change,
   * and off when the call ends.
   */
  onWorkingSound?: (on: boolean) => void;
  /**
   * A failure the person should hear, as a sentence to say: a new failure, and
   * each utterance lost to one. The surface sounds its error tone and says it.
   */
  onProblem?: (said: string) => void;
}

/** What the line is doing now, for the call bar. */
export interface DirectCallStatus {
  line: 'listening' | 'hearing' | 'sending' | 'working' | 'speaking';
  /** When the chat agent started working, while it is. */
  workingSince: number | null;
  /** The last engine failure, naming the engine and what happens next; cleared by that engine's next success. */
  failure: string | null;
  /** Interim: utterances read or being sent, not yet delivered. */
  pending: number;
}

/**
 * Whether the agent-working sound plays: the chat agent is working and the call
 * is not speaking. Speech is not silence, so it stops while the call speaks and
 * starts again if the agent is still working when the speech ends. Hearing the
 * user or sending their words changes nothing: the agent is still at work.
 */
export function agentWorkingSound(s: Pick<DirectCallStatus, 'line' | 'workingSince'>): boolean {
  return s.workingSince !== null && s.line !== 'speaking';
}

/** A place in the chat's replies: message `seq`, from character `offset` of its text. */
export interface ReadingAt {
  seq: number;
  offset: number;
}

export interface DirectCall {
  /** Feed the microphone (16 kHz mono PCM16). Ignored while muted. */
  pushPcm(pcm: Int16Array): void;
  /** The chat agent's turn state, from the surface's own view of the chat. */
  setAgentWorking(working: boolean, since?: number): void;
  /**
   * The agent's reply text so far, for one assistant message (`key` is that
   * message's identity on the surface). Each whole sentence is made and read as
   * soon as it is complete, in order; `final` says the message is complete, so
   * the rest of it is read. Call it again with the longer text as it streams.
   */
  agentText(key: number, text: string, final: boolean): void;
  /**
   * Say one short line of the call's own, in the call's voice (the same engine as the reply),
   * after anything already queued. It is not part of the chat's reply: it has no place in the
   * reading position. A failure is reported like any other speech failure.
   */
  announce(text: string): void;
  setMuted(muted: boolean): void;
  /** Add a line to the call's trace, stamped by the trace with the time it was added. */
  note(line: string): void;
  status(): DirectCallStatus;
  /** Stop listening and reading; nothing more is sent. */
  end(): void;
}

/** A wait as it is said: `40 seconds`, `14 minutes`, `2 hours`. */
function spoken(ms: number): string {
  const [n, unit] =
    ms < 90_000
      ? [Math.max(1, Math.round(ms / 1000)), 'second']
      : ms < 90 * 60_000
        ? [Math.round(ms / 60_000), 'minute']
        : [Math.round(ms / 3_600_000), 'hour'];
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}

/** The loudest sample of `pcm` in dBFS, so near-silence on the microphone shows in the trace. */
function peakDb(pcm: Int16Array): string {
  let peak = 0;
  for (const v of pcm) peak = Math.max(peak, Math.abs(v));
  return peak === 0 ? '-Infinity' : (20 * Math.log10(peak / 32768)).toFixed(0);
}

export function startDirectCall(
  given: DirectCallEngines | DirectStreamingCallEngines,
  opts: DirectCallOptions,
  onStatus: (s: DirectCallStatus) => void,
): DirectCall {
  // A streaming engine call has no `stt`, `turn` or `vad`; those paths only run without one.
  const engines = given as { tts: DirectTextToSpeech } & Partial<Omit<DirectCallEngines, 'tts'>> & {
      flux?: DirectStreamingStt;
    };
  const now = opts.now ?? Date.now;
  let ended = false;
  let muted = false;
  let pending = 0;
  let workingSince: number | null = null;
  let failure: { engine: string; message: string; next: string | null } | null = null;
  let speaking = false;
  /** Streaming engine only: a turn has started and not yet ended. */
  let fluxHearing = false;
  let sendChain: Promise<void> = Promise.resolve();
  const timing = opts.onTiming ?? ((): void => undefined);
  /** When the last turn reached the chat, until its reply's first sound is timed. */
  let sentAt: number | null = null;
  /** Its reply's first text, once it has arrived. */
  let replyTextAt: number | null = null;
  // Every line of the call's log names the utterance it is about (`u3`), so a turn can be
  // rebuilt afterwards: the speech, each Smart Turn query, the transcript, the send and the reply.
  /** The utterance Silero last heard begin. */
  let utt = 0;
  /** Smart Turn queries and the last score in the current utterance. */
  let checks = 0;
  let lastScore: number | null = null;
  /** The utterance whose turn reached the chat last, for the reply's lines, and when. */
  let sentUtt = 0;

  function speechStarted(how: string): void {
    utt++;
    checks = 0;
    lastScore = null;
    // Speech that begins before the last turn's reply has even started is where a turn that
    // was cut off shows (the person carried on), so the gap is a fact worth having in the log.
    const after =
      sentAt !== null && replyTextAt === null
        ? `, ${now() - sentAt}ms after u${sentUtt} was sent and before its reply began`
        : sentAt !== null
          ? `, ${now() - sentAt}ms after u${sentUtt} was sent, while its reply was starting`
          : '';
    timing(
      `u${utt} speech started (${how})${speaking ? ' while a reply is being read' : ''}${after}`,
    );
  }

  const segmenter = createVadSegmenter({
    threshold: opts.vadThreshold ?? DEFAULT_VAD_THRESHOLD,
    minSpeechMs: opts.minSpeechMs ?? DEFAULT_MIN_SPEECH_MS,
    turnEndQuietMs: opts.turnEndQuietMs ?? DEFAULT_TURN_END_QUIET_MS,
    pauseMs: opts.pauseMs ?? DEFAULT_PAUSE_MS,
    ...(opts.endBand !== undefined ? { endBand: opts.endBand } : {}),
    onSpeechStart: (p) => speechStarted(`vad ${p.toFixed(2)}`),
    onDiscard: (ms) =>
      timing(
        `u${utt} speech dropped: ${ms}ms of speech is under the ${opts.minSpeechMs ?? DEFAULT_MIN_SPEECH_MS}ms minimum`,
      ),
    onPause: (pcm, seq, final) => {
      const seconds = (pcm.length / DIRECT_CALL_SAMPLE_RATE).toFixed(1);
      if (final) {
        if (failure?.engine === engines.turn!.label) return;
        const utterance = segmenter.cut(seq);
        if (utterance) {
          timing(
            `u${utt} turn ended by ${opts.turnEndQuietMs ?? DEFAULT_TURN_END_QUIET_MS}ms of quiet after ${seconds}s (${checks} Smart Turn ${checks === 1 ? 'check' : 'checks'}, last ${lastScore === null ? 'none' : lastScore.toFixed(2)}, ${utterance.speechMs}ms of speech)`,
          );
          deliver(utterance, utt);
        }
        return;
      }
      const threshold = opts.turnComplete ?? TURN_COMPLETE;
      const asked = now();
      const mine = utt;
      checks++;
      timing(
        `u${mine} paused after ${seconds}s of audio, ${segmenter.voicedMs}ms of it speech (check ${checks})`,
      );
      engines.turn!.probability(pcm).then(
        (p) => {
          succeeded(engines.turn!.label);
          if (ended) return;
          lastScore = p;
          // Each verdict, so the thresholds can be set from what calls really score.
          const check = `u${mine} turn check ${p.toFixed(2)} (finished at ${threshold}) after ${seconds}s, took ${now() - asked}ms`;
          if (p < threshold) {
            timing(`${check}: still listening`);
            return;
          }
          const utterance = segmenter.cut(seq);
          timing(`${check}: ${utterance ? 'sent' : 'speech had resumed'}`);
          if (utterance) deliver(utterance, mine);
        },
        (e: Error) => fail(engines.turn!.label, e),
      );
    },
  });

  function status(): DirectCallStatus {
    const line: DirectCallStatus['line'] = speaking
      ? 'speaking'
      : segmenter.speaking || fluxHearing
        ? 'hearing'
        : pending > 0
          ? 'sending'
          : workingSince !== null
            ? 'working'
            : 'listening';
    return {
      line,
      workingSince,
      failure: failure
        ? `${failure.engine} — ${failure.message}${failure.next ? ` · ${failure.next}` : ''}`
        : null,
      pending,
    };
  }
  let last = '';
  let workingSound = false;
  function syncWorkingSound(on: boolean): void {
    if (on === workingSound) return;
    workingSound = on;
    timing(`working sound ${on ? 'on' : 'off'}`);
    opts.onWorkingSound?.(on);
  }
  let line: DirectCallStatus['line'] = 'listening';
  let lineSince = now();
  function emit(): void {
    if (ended) return;
    const s = status();
    if (s.line !== line) {
      const at = now();
      timing(`line ${line} for ${at - lineSince}ms, now ${s.line}`);
      line = s.line;
      lineSince = at;
    }
    const key = JSON.stringify(s);
    if (key === last) return;
    last = key;
    onStatus(s);
    syncWorkingSound(agentWorkingSound(s));
  }
  /** `lost`: the person's words went with it. `retrying`: they are held and asked for again. */
  function fail(engine: string, e: Error, what?: 'lost' | 'retrying'): void {
    if (ended) return;
    const wait = e instanceof EngineError ? e.retryAfterMs : undefined;
    const next =
      what === 'retrying' ? 'trying again' : wait !== undefined ? `back in ${spoken(wait)}` : null;
    const fresh = failure?.engine !== engine || failure.message !== e.message;
    if (fresh) timing(`failure: ${engine} — ${e.message}${next ? ` · ${next}` : ''}`);
    failure = { engine, message: e.message, next };
    emit();
    if (fresh || what === 'lost') {
      opts.onProblem?.(
        `${what === 'lost' ? 'I didn’t catch that. ' : ''}${engine}: ${e.message.replace(/\.$/, '')}${next ? `, ${next}` : ''}.`,
      );
    }
  }
  function succeeded(engine: string): void {
    if (failure?.engine === engine) {
      failure = null;
      emit();
    }
  }

  // ---- speech in: utterance → words → the user's turn, strictly in order ----
  function deliver({ pcm }: Utterance, id: number): void {
    const cutAt = now();
    const read = transcribe(pcm).then(
      (t) => {
        timing(
          `u${id} transcribe ${now() - cutAt}ms for ${(pcm.length / DIRECT_CALL_SAMPLE_RATE).toFixed(1)}s of audio, peak ${peakDb(pcm)}dBFS${t.trim() === '' ? ', no words' : `: ${JSON.stringify(t.trim().slice(0, 160))}`}`,
        );
        succeeded(engines.stt!.label);
        return t.trim();
      },
      (e: Error) => {
        fail(engines.stt!.label, e, 'lost');
        return '';
      },
    );
    queueSend(read, id, cutAt);
  }

  /** The words of a turn, in order after the turns before it, then sent. */
  function queueSend(read: Promise<string>, id: number, cutAt: number): void {
    pending++;
    emit();
    sendChain = sendChain.then(async () => {
      try {
        const text = await read;
        if (ended || !text) return;
        const sendAt = now();
        await opts.sendTurn(text);
        sentAt = now();
        replyTextAt = null;
        sentUtt = id;
        timing(`u${id} send ${sentAt - sendAt}ms; ${sentAt - cutAt}ms from the end of speech`);
        succeeded('Sending');
      } catch (e) {
        fail('Sending', e as Error, 'lost');
      } finally {
        pending--;
        emit();
      }
    });
  }

  /** Asked again while the engine says it will answer shortly; anything longer is a failure. */
  async function transcribe(pcm: Int16Array): Promise<string> {
    for (;;) {
      try {
        return await engines.stt!.transcribe(pcm);
      } catch (e) {
        const wait = e instanceof EngineError ? e.retryAfterMs : undefined;
        if (ended || wait === undefined || wait > RETRY_WITHIN_MS) throw e;
        fail(engines.stt!.label, e as Error, 'retrying');
        await new Promise((r) => setTimeout(r, wait));
        if (ended) return '';
      }
    }
  }

  // ---- speech out: the reply's sentences, made as they complete and played in order ----
  // At most this many pieces are being made ahead of the one playing.
  const LOOKAHEAD = 2;
  interface Item {
    /** The message it is from, and where in its text the piece starts. */
    key: number;
    start: number;
    text: string;
    prepared: Promise<PreparedSpeech> | null;
    /** The first piece read after a turn was sent: its first sound is timed. */
    first: boolean;
    /** The call's own line, not the chat's reply: it has no reading position. */
    announcement?: boolean;
  }
  let generation = 0;
  let current: PreparedSpeech | null = null;
  let items: Item[] = [];
  let pumping = false;
  /** How much of each message's text has been queued, and which message was last read. */
  const consumed = new Map<number, number>();
  let lastKey = -Infinity;
  /** Messages at or below this are not read: barge-in or a failed voice dropped the rest of them. */
  let floor = -Infinity;
  /** The piece playing now. */
  let playing: Item | null = null;
  let reported = '';

  /** Tell the device where reading would carry on from, when that has changed. */
  function report(): void {
    if (!opts.onReading || ended) return;
    const next = [playing, items[0]].find((i) => i && i.announcement !== true) ?? undefined;
    const at: ReadingAt | null = next
      ? { seq: next.key, offset: next.start }
      : lastKey > -Infinity
        ? { seq: lastKey, offset: consumed.get(lastKey) ?? 0 }
        : null;
    if (at === null) return;
    const key = `${at.seq}:${at.offset}`;
    if (key === reported) return;
    reported = key;
    opts.onReading(at);
  }

  function prefetch(): void {
    for (const item of items.slice(0, LOOKAHEAD)) {
      if (item.prepared) continue;
      const askedAt = now();
      item.prepared = engines.tts.prepare(item.text);
      // A streamed piece is prepared at its first audio; the rest arrives while it waits or plays.
      item.prepared.then(
        (p) => {
          timing(`speak ${now() - askedAt}ms to first audio for ${item.text.length} characters`);
          void p.audioMs?.then(() => timing(`speak ${now() - askedAt}ms to all audio`));
        },
        () => undefined,
      );
      // A prepare that fails while an earlier piece plays is reported when it is reached.
      item.prepared.catch(() => undefined);
    }
  }

  function dropQueue(): void {
    for (const item of items)
      void item.prepared?.then(
        (p) => p.stop(),
        () => undefined,
      );
    items = [];
  }

  function stopReading(): void {
    generation++;
    current?.stop();
    current = null;
    dropQueue();
    floor = Math.max(floor, lastKey);
    playing = null;
    report();
    if (speaking) {
      speaking = false;
      emit();
    }
  }

  async function playWithinItsAudio(piece: PreparedSpeech): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const overrun = piece.audioMs?.then(
      (audioMs) =>
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`playback did not finish within ${audioMs + PLAY_MARGIN_MS}ms`)),
            audioMs + PLAY_MARGIN_MS,
          );
        }),
    );
    try {
      await (overrun ? Promise.race([piece.play(), overrun]) : piece.play());
    } finally {
      clearTimeout(timer);
    }
  }

  async function pump(): Promise<void> {
    if (pumping) return;
    pumping = true;
    const gen = generation;
    try {
      speaking = true;
      emit();
      while (!ended && gen === generation && items.length > 0) {
        prefetch();
        const item = items[0]!;
        let piece: PreparedSpeech;
        try {
          piece = await item.prepared!;
          succeeded(engines.tts.label);
        } catch (e) {
          if (gen !== generation) return;
          fail(engines.tts.label, e as Error);
          // The rest of this reply is not read by another voice, nor by this one again.
          floor = Math.max(floor, lastKey);
          dropQueue();
          return;
        }
        if (ended || gen !== generation) {
          piece.stop();
          return;
        }
        items.shift();
        playing = item;
        report();
        prefetch();
        if (item.first && sentAt !== null) {
          timing(`u${sentUtt} first sound ${now() - sentAt}ms after the turn was sent`);
          sentAt = null;
        }
        current = piece;
        try {
          await playWithinItsAudio(piece);
        } catch (e) {
          piece.stop();
          if (gen === generation) {
            fail(engines.tts.label, e as Error);
            floor = Math.max(floor, lastKey);
            dropQueue();
          }
          return;
        }
        if (current === piece) current = null;
        if (playing === item) playing = null;
      }
    } finally {
      pumping = false;
      if (gen === generation) report();
      if (gen === generation) {
        if (speaking) {
          speaking = false;
          emit();
        }
      } else if (items.length > 0 && !ended) {
        void pump();
      }
    }
  }

  /** Each message not read, said once in the log with why, so a silent reply explains itself. */
  const unreadLogged = new Set<string>();
  function unread(key: number, why: string): void {
    const id = `${key}:${why}`;
    if (unreadLogged.has(id)) return;
    unreadLogged.add(id);
    timing(`reply message ${key} not read: ${why}`);
  }

  function agentText(key: number, text: string, final: boolean): void {
    if (ended) return;
    if (key <= floor) {
      unread(key, 'reading was stopped (barge-in or a failed voice) at or after it');
      return;
    }
    const from = opts.readFrom;
    if (from !== undefined && key < from.seq) {
      // Replies reach here only after the reading position, so a message before it
      // means the position is not from this chat: say so rather than stay silent.
      unread(key, `it is before the reading position (message ${from.seq})`);
      fail(
        'Reading position',
        new Error(
          `this reply (message ${key}) is before where the call was told to carry on (message ${from.seq}), so it was not read`,
        ),
      );
      return;
    }
    if (from !== undefined && key === from.seq && !consumed.has(key))
      consumed.set(key, from.offset);
    lastKey = Math.max(lastKey, key);
    const done = consumed.get(key) ?? 0;
    if (done >= text.length) return;
    const raw = text.slice(done);
    if (sentAt !== null && replyTextAt === null) {
      replyTextAt = now();
      timing(`u${sentUtt} reply text ${replyTextAt - sentAt}ms after the turn was sent`);
    }
    const cut = final ? raw.length : completeSentencesEnd(raw);
    if (cut === 0) return;
    consumed.set(key, done + cut);
    const pieces = speakablePiecesAt(raw.slice(0, cut));
    if (pieces.length === 0) {
      unread(key, 'nothing in it is speakable (spec/07 § What a call skips)');
      report();
      return;
    }
    const timeFirst = sentAt !== null && !items.some((i) => i.first);
    items.push(
      ...pieces.map((p, i) => ({
        key,
        start: done + p.start,
        text: p.text,
        prepared: null,
        first: timeFirst && i === 0,
      })),
    );
    if (timeFirst && replyTextAt !== null) {
      timing(`first sentence ${now() - replyTextAt}ms after the reply's first text`);
    }
    prefetch();
    void pump();
  }

  // ---- the microphone: 512-sample windows, each judged by Silero in order ----
  let carry = new Int16Array(0);
  let vadChain: Promise<void> = Promise.resolve();
  /** Bumped when the stream restarts, so a window judged before that is not applied after it. */
  let streamId = 0;
  engines.vad?.reset();

  function judge(window: Int16Array): void {
    const id = streamId;
    vadChain = vadChain.then(async () => {
      if (ended || id !== streamId) return;
      let p: number;
      try {
        p = await engines.vad!.probability(window);
      } catch (e) {
        fail(engines.vad!.label, e as Error);
        return;
      }
      if (ended || id !== streamId) return;
      succeeded(engines.vad!.label);
      const wasSpeaking = segmenter.speaking;
      segmenter.push(window, p);
      if (
        speaking &&
        p >= (opts.vadThreshold ?? DEFAULT_VAD_THRESHOLD) &&
        segmenter.voicedMs >= (opts.interruptMinSpeechMs ?? DEFAULT_INTERRUPT_MIN_SPEECH_MS)
      )
        stopReading();
      if (wasSpeaking !== segmenter.speaking) emit();
    });
  }

  // ---- a streaming engine (Deepgram Flux): it hears the call and ends each turn ----
  const flux = engines.flux;
  let fluxStream: { push(pcm: Int16Array): void; close(): void } | null = null;
  let fluxAttempt = 0;
  let fluxRetry: ReturnType<typeof setTimeout> | null = null;
  /** The stream position (seconds) the current turn started at, for its length. */
  let fluxTurnFrom = 0;

  function openFlux(): void {
    if (!flux || ended || muted || fluxStream || fluxRetry) return;
    const mine: { current: { push(pcm: Int16Array): void; close(): void } | null } = {
      current: null,
    };
    const stream = flux.open({
      onEvent: (e) => {
        if (ended || fluxStream !== mine.current) return;
        onFluxEvent(e);
      },
      onClosed: (error, retryable) => {
        if (ended || fluxStream !== mine.current) return;
        fluxStream = null;
        const lost = fluxHearing;
        fluxHearing = false;
        if (lost) timing(`u${utt} turn lost: the stream to ${flux.label} ended mid-turn`);
        if (!retryable || muted) {
          fail(flux.label, error);
          return;
        }
        fail(flux.label, error, 'retrying');
        const wait = (opts.reconnectDelayMs ?? ((n) => Math.min(10_000, 500 * 2 ** n)))(
          fluxAttempt++,
        );
        fluxRetry = setTimeout(() => {
          fluxRetry = null;
          openFlux();
        }, wait);
      },
    });
    mine.current = stream;
    fluxStream = stream;
  }

  function closeFlux(): void {
    if (fluxRetry) clearTimeout(fluxRetry);
    fluxRetry = null;
    const s = fluxStream;
    fluxStream = null;
    s?.close();
    fluxHearing = false;
  }

  function onFluxEvent(e: FluxEvent): void {
    if (e.kind === 'ready') {
      fluxAttempt = 0;
      succeeded(flux!.label);
      timing('flux stream ready');
      return;
    }
    if (e.kind === 'ping') return;
    if (e.kind === 'start') {
      fluxHearing = true;
      fluxTurnFrom = e.firstWordStart ?? e.windowEnd;
      speechStarted(`flux turn ${e.turnIndex}`);
      // Speech while a reply is being read stops the reading (barge-in).
      if (speaking) stopReading();
      emit();
      return;
    }
    if (e.kind === 'update') {
      // Flux reports silence as updates with no words; only words are speech. A turn whose
      // start was missed (the stream reopened mid-turn) is heard from its first words.
      if (!fluxHearing && e.transcript.trim() !== '') {
        fluxHearing = true;
        fluxTurnFrom = e.firstWordStart ?? e.windowEnd;
        speechStarted(`flux turn ${e.turnIndex}, start not seen`);
        if (speaking) stopReading();
        emit();
      }
      return;
    }
    if (e.kind === 'eager') {
      timing(
        `u${utt} flux eager end of turn (confidence ${(e.confidence ?? 0).toFixed(2)}): ${JSON.stringify(e.transcript.slice(0, 160))}`,
      );
      return;
    }
    if (e.kind === 'resumed') {
      timing(`u${utt} flux turn resumed after an eager end`);
      return;
    }
    // end
    if (!fluxHearing) {
      speechStarted(`flux turn ${e.turnIndex}, start not seen`);
      fluxTurnFrom = e.firstWordStart ?? e.windowEnd;
    }
    fluxHearing = false;
    const id = utt;
    const seconds = Math.max(0, e.windowEnd - fluxTurnFrom).toFixed(1);
    const lag =
      e.lastWordEnd !== undefined
        ? `, last word ${Math.max(0, Math.round((e.windowEnd - e.lastWordEnd) * 1000))}ms before`
        : '';
    timing(
      `u${id} turn ended by flux after ${seconds}s (confidence ${(e.confidence ?? 0).toFixed(2)}, trigger ${e.trigger ?? 'model'}${lag})`,
    );
    const text = e.transcript.trim();
    if (text === '') {
      timing(`u${id} transcribe 0ms for ${seconds}s of audio, no words`);
      emit();
      return;
    }
    timing(`u${id} transcribe 0ms for ${seconds}s of audio: ${JSON.stringify(text.slice(0, 160))}`);
    queueSend(Promise.resolve(text), id, now());
  }

  return {
    pushPcm(pcm) {
      if (ended || muted) return;
      if (flux) {
        openFlux();
        fluxStream?.push(pcm);
        return;
      }
      let buf = pcm;
      if (carry.length > 0) {
        buf = new Int16Array(carry.length + pcm.length);
        buf.set(carry, 0);
        buf.set(pcm, carry.length);
      }
      let at = 0;
      for (; at + SILERO_WINDOW <= buf.length; at += SILERO_WINDOW)
        judge(buf.slice(at, at + SILERO_WINDOW));
      carry = buf.slice(at);
    },
    setAgentWorking(working, since) {
      const next = working ? (workingSince ?? since ?? now()) : null;
      if (next === workingSince) return;
      workingSince = next;
      emit();
    },
    agentText,
    announce(text) {
      if (ended) return;
      items.push({
        key: lastKey,
        start: 0,
        text,
        prepared: null,
        first: false,
        announcement: true,
      });
      prefetch();
      void pump();
    },
    setMuted(m) {
      muted = m;
      if (m && flux) {
        // What was heard before the mute is dropped: the stream is closed, and opens afresh on unmute.
        closeFlux();
      } else if (m) {
        // What was heard before the mute is dropped, and the model starts the stream afresh.
        streamId++;
        carry = new Int16Array(0);
        segmenter.flush();
        engines.vad?.reset();
      }
      emit();
    },
    note: timing,
    status,
    end() {
      if (ended) return;
      stopReading();
      syncWorkingSound(false);
      ended = true;
      closeFlux();
    },
  };
}

// ---- Cloud engines, reached through the chat's host (the same on every surface) ----

/** The surface's authenticated JSON POST; rejects with `engineErrorOf` the body on a non-2xx. */
export type DirectCallPost = <T>(path: string, body: object) => Promise<T>;

/** The server's refusal of a direct-call request (`{message, retryAfterMs?}`), or null when the body is not one. */
export function engineErrorOf(body: unknown): EngineError | null {
  if (typeof body !== 'object' || body === null) return null;
  const { message, retryAfterMs } = body as { message?: unknown; retryAfterMs?: unknown };
  if (typeof message !== 'string') return null;
  return new EngineError(message, typeof retryAfterMs === 'number' ? retryAfterMs : undefined);
}

/** 16 kHz mono PCM16 as a WAV file. */
export function pcm16ToWav(pcm: Int16Array, sampleRate = DIRECT_CALL_SAMPLE_RATE): Uint8Array {
  const out = new Uint8Array(44 + pcm.length * 2);
  const v = new DataView(out.buffer);
  const ascii = (o: number, s: string): void => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  ascii(0, 'RIFF');
  v.setUint32(4, 36 + pcm.length * 2, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  ascii(36, 'data');
  v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, pcm[i]!, true);
  return out;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Base64 without Buffer or btoa, so it runs the same in a browser, Node and React Native. */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += B64[n >> 18]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!;
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i]! << 16;
    out += `${B64[n >> 18]!}${B64[(n >> 12) & 63]!}==`;
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += `${B64[n >> 18]!}${B64[(n >> 12) & 63]!}${B64[(n >> 6) & 63]!}=`;
  }
  return out;
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const n =
      (B64.indexOf(clean[i]!) << 18) |
      (B64.indexOf(clean[i + 1] ?? 'A') << 12) |
      ((i + 2 < clean.length ? B64.indexOf(clean[i + 2]!) : 0) << 6) |
      (i + 3 < clean.length ? B64.indexOf(clean[i + 3]!) : 0);
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

/** Little-endian PCM16 bytes as samples. */
export function bytesToPcm16(bytes: Uint8Array): Int16Array {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Int16Array(Math.floor(bytes.byteLength / 2));
  for (let i = 0; i < out.length; i++) out[i] = v.getInt16(i * 2, true);
  return out;
}

/**
 * What a call's cloud engines were sent, counted on the device as each request
 * succeeds (spec/07 § Call cost): the host prices it when the call ends. An
 * on-device engine is never counted; it costs nothing.
 */
export interface DirectCallMeter {
  utteranceSeconds: number[];
  ttsRequests: number;
  ttsCharacters: number;
  /** Seconds of audio the spoken pieces came back as (an engine billed by the audio needs it). */
  ttsAudioSeconds: number;
  /** What the host priced the cloud requests at so far, in US dollars (spec/07 § Call cost). */
  costUsd: number;
  /** A cloud request the host has no price for: `costUsd` is then only what is known. */
  unpriced: boolean;
  /** Told the running cost each time a priced request lands, for the call bar. */
  onCost?: (cost: LiveCallCost) => void;
}

export function newDirectCallMeter(onCost?: (cost: LiveCallCost) => void): DirectCallMeter {
  return {
    utteranceSeconds: [],
    ttsRequests: 0,
    ttsCharacters: 0,
    ttsAudioSeconds: 0,
    costUsd: 0,
    unpriced: false,
    ...(onCost !== undefined ? { onCost } : {}),
  };
}

/** Add one request's price, as the host answered it; `null` is a request it has no price for. */
function meterCost(meter: DirectCallMeter, costUsd: number | null): void {
  if (costUsd === null) meter.unpriced = true;
  else meter.costUsd += costUsd;
  meter.onCost?.(directCallCost(meter));
}

/** A direct call's running cost for its bar: an estimate once a cloud request has no price, since only the rest is counted. */
export function directCallCost(meter: DirectCallMeter): LiveCallCost {
  return { usd: meter.costUsd, estimate: meter.unpriced };
}

/** Tell the chat's host a direct call has opened, so it leaves the `Call started` line. */
export async function reportDirectCallStart(args: {
  post: DirectCallPost;
  chatId: string;
  /** The call's record, which the host then holds live. */
  callId: string;
}): Promise<void> {
  await args.post('/api/voice/direct/start', { chatId: args.chatId, callId: args.callId });
}

/**
 * Tell the chat's host the call has ended, with what its cloud engines were
 * sent, so it costs the call and writes its line into the chat. Every direct
 * call ends this way, on-device engines too.
 */
export async function reportDirectCallEnd(args: {
  post: DirectCallPost;
  chatId: string;
  /** The call's record, so every device's part of one call is one line. */
  callId: string;
  startedAt: number;
  call: Pick<ResolvedDirectCall, 'stt' | 'tts'>;
  meter: DirectCallMeter;
}): Promise<void> {
  await args.post('/api/voice/direct/end', {
    chatId: args.chatId,
    callId: args.callId,
    startedAt: args.startedAt,
    usage: {
      stt: {
        engine: args.call.stt.engine,
        model: args.call.stt.model,
        utteranceSeconds: args.meter.utteranceSeconds,
      },
      tts: {
        engine: args.call.tts.engine,
        model: args.call.tts.model,
        requests: args.meter.ttsRequests,
        characters: args.meter.ttsCharacters,
        ...(args.call.tts.engine === 'gemini' ? { audioSeconds: args.meter.ttsAudioSeconds } : {}),
      },
    },
  });
}

export function cloudSpeechToText(args: {
  post: DirectCallPost;
  chatId: string;
  engine: CloudSttEngine;
  model: string;
  meter: DirectCallMeter;
}): DirectSpeechToText {
  return {
    label: STT_ENGINE_LABEL[args.engine],
    async transcribe(pcm) {
      const r = await args.post<{ transcript: string; costUsd: number | null }>(
        '/api/voice/direct/transcribe',
        {
          chatId: args.chatId,
          engine: args.engine,
          model: args.model,
          audioBase64: bytesToBase64(pcm16ToWav(pcm)),
        },
      );
      args.meter.utteranceSeconds.push(pcm.length / DIRECT_CALL_SAMPLE_RATE);
      meterCost(args.meter, r.costUsd);
      return r.transcript;
    },
  };
}

/**
 * Deepgram Flux for a direct call, reached through the chat's host (the key is
 * the host's). One streamed POST carries Flux's events back as newline-delimited
 * JSON (`{sessionId}`, `{event}`, `{error}`); the microphone goes up as ordered
 * POSTs to the session. Closing hangs up the stream, and the host closes Flux.
 * Audio pushed before the host says the stream is ready is held and sent then.
 */
export function cloudFluxStream(args: {
  post: DirectCallPost;
  stream: DirectCallStreamPost;
  chatId: string;
  params: FluxParams;
  meter: DirectCallMeter;
}): DirectStreamingStt {
  /** At least this much is sent per request: 100 ms, so a phone's small frames are not a request each. */
  const MIN_SAMPLES = 1600;
  /** Audio held while the stream opens, at most this long; more means the host never answered. */
  const MAX_HELD_SAMPLES = DIRECT_CALL_SAMPLE_RATE * 15;
  let everReady = false;
  return {
    label: STT_ENGINE_LABEL['deepgram-flux'],
    open(h) {
      const abort = new AbortController();
      let closedByUs = false;
      let over = false;
      let sessionId: string | null = null;
      let ready = false;
      let held: Int16Array[] = [];
      let heldSamples = 0;
      let sending = false;
      let seq = 0;
      let sentSamples = 0;
      let lastCost = 0;
      const finish = (error: Error, retryable: boolean): void => {
        if (over) return;
        over = true;
        count();
        abort.abort();
        if (!closedByUs) h.onClosed(error, retryable);
      };
      /** What the stream carried is billed by its length. */
      let counted = false;
      const count = (): void => {
        if (counted) return;
        counted = true;
        if (sentSamples > 0)
          args.meter.utteranceSeconds.push(sentSamples / DIRECT_CALL_SAMPLE_RATE);
      };
      const pump = (force: boolean): void => {
        if (sending || over || !ready || sessionId === null || heldSamples === 0) return;
        if (!force && heldSamples < MIN_SAMPLES) return;
        const joined = new Int16Array(heldSamples);
        let at = 0;
        for (const c of held) {
          joined.set(c, at);
          at += c.length;
        }
        held = [];
        heldSamples = 0;
        sending = true;
        args
          .post('/api/voice/direct/flux/audio', {
            chatId: args.chatId,
            sessionId,
            seq: seq++,
            pcmBase64: bytesToBase64(
              new Uint8Array(joined.buffer, joined.byteOffset, joined.byteLength),
            ),
          })
          .then(
            () => {
              sentSamples += joined.length;
              sending = false;
              pump(false);
            },
            (e: Error) => {
              sending = false;
              finish(e, true);
            },
          );
      };
      void (async () => {
        try {
          for await (const line of args.stream(
            '/api/voice/direct/flux',
            { chatId: args.chatId, ...args.params },
            abort.signal,
          )) {
            if (over) return;
            const l = line as {
              sessionId?: string;
              event?: FluxEvent;
              error?: { message?: string; retryable?: boolean; retryAfterMs?: number };
              done?: boolean;
            };
            if (typeof l.sessionId === 'string') {
              sessionId = l.sessionId;
              continue;
            }
            if (l.error) {
              finish(
                new EngineError(l.error.message ?? 'the stream failed', l.error.retryAfterMs),
                l.error.retryable ?? everReady,
              );
              return;
            }
            if (l.event) {
              const e = l.event;
              if (e.kind === 'ready') {
                ready = true;
                everReady = true;
                h.onEvent(e);
                pump(true);
                continue;
              }
              if (e.kind !== 'ping' && typeof e.costUsd === 'number') {
                meterCost(args.meter, e.costUsd - lastCost);
                lastCost = e.costUsd;
              }
              h.onEvent(e);
              continue;
            }
            if (l.done) break;
          }
          finish(new Error('the stream to the host ended'), everReady);
        } catch (e) {
          finish(e as Error, everReady);
        }
      })();
      return {
        push(pcm) {
          if (over) return;
          held.push(pcm);
          heldSamples += pcm.length;
          if (!ready && heldSamples > MAX_HELD_SAMPLES) {
            finish(new Error('the chat’s host has not opened the stream'), false);
            return;
          }
          pump(false);
        },
        close() {
          closedByUs = true;
          over = true;
          count();
          abort.abort();
        },
      };
    },
  };
}

/**
 * The surface's authenticated POST whose answer is newline-delimited JSON: each
 * line is yielded parsed, as it arrives. Aborting `signal` hangs up, which makes
 * the server stop the engine. Rejects with the server's message on a non-2xx.
 */
export type DirectCallStreamPost = (
  path: string,
  body: object,
  signal: AbortSignal,
) => AsyncIterable<unknown>;

/** Newline-delimited JSON in a response body, one parsed value at a time. */
export async function* ndjsonLines(
  body: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array>,
): AsyncGenerator<unknown> {
  const decoder = new TextDecoder();
  let tail = '';
  const parse = (line: string): unknown => {
    try {
      return JSON.parse(line);
    } catch {
      throw new Error(`the server sent a line that is not JSON: ${line.slice(0, 80)}`);
    }
  };
  const chunks: AsyncIterable<Uint8Array> =
    Symbol.asyncIterator in body
      ? (body as AsyncIterable<Uint8Array>)
      : readerIterable((body as ReadableStream<Uint8Array>).getReader());
  for await (const part of chunks) {
    tail += decoder.decode(part, { stream: true });
    let nl = tail.indexOf('\n');
    while (nl >= 0) {
      const line = tail.slice(0, nl).trim();
      tail = tail.slice(nl + 1);
      if (line) yield parse(line);
      nl = tail.indexOf('\n');
    }
  }
  tail += decoder.decode();
  if (tail.trim()) yield parse(tail.trim());
}

async function* readerIterable(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  try {
    for (;;) {
      const r = await reader.read();
      if (r.done) return;
      yield r.value;
    }
  } finally {
    reader.releaseLock();
  }
}

/** One reply piece being played as its audio arrives. */
export interface PcmPlayback {
  /** Queue more audio after what is already queued. */
  write(pcm: Int16Array): void;
  /** No more audio is coming; resolves when everything queued has played out (or it was stopped). */
  finish(): Promise<void>;
  /** Stops it now and drops what is queued. Idempotent. */
  stop(): void;
}

/** A surface's player that can be appended to while it plays. */
export interface PcmStreamPlayer {
  open(sampleRate: number): PcmPlayback;
}

type SpeakLine =
  | { kind: 'chunk'; pcm: Int16Array; sampleRate: number }
  | { kind: 'done'; costUsd: number | null };

/** Reads one line of a streamed speak answer; an engine's error line throws its message. */
function speakLine(raw: unknown): SpeakLine {
  const o = (raw ?? {}) as Record<string, unknown>;
  const err = o['error'] as { message?: unknown } | undefined;
  if (err) throw new Error(typeof err.message === 'string' ? err.message : 'speech failed');
  if (o['done'] === true) {
    const c = o['costUsd'];
    return { kind: 'done', costUsd: typeof c === 'number' ? c : null };
  }
  if (typeof o['pcmBase64'] === 'string' && typeof o['sampleRate'] === 'number') {
    return {
      kind: 'chunk',
      pcm: bytesToPcm16(base64ToBytes(o['pcmBase64'])),
      sampleRate: o['sampleRate'],
    };
  }
  throw new Error('the server sent audio the call cannot read');
}

export function cloudTextToSpeech(args: {
  post: DirectCallPost;
  chatId: string;
  engine: CloudTtsEngine;
  model: string;
  voice: string;
  sound: DirectTtsSound;
  meter: DirectCallMeter;
  /**
   * The surface's player for a whole clip of 24 kHz PCM16. Used when the
   * surface cannot play a clip as it arrives (`stream` unset): the reply piece
   * is then made whole before it plays.
   */
  play?: (pcm: Int16Array, sampleRate: number) => PreparedSpeech;
  /**
   * Stream the audio: each piece plays from its first chunk instead of when it
   * is whole. Set only by a surface that can do it; a failure is never made up
   * by the whole-clip path.
   */
  stream?: { post: DirectCallStreamPost; player: PcmStreamPlayer };
}): DirectTextToSpeech {
  const { play, stream } = args;
  if (!stream && !play) throw new Error('a cloud voice needs a player');
  const request = (text: string, streaming: boolean): object => ({
    chatId: args.chatId,
    engine: args.engine,
    model: args.model,
    voice: args.voice,
    sound: args.sound,
    text,
    ...(streaming ? { stream: true } : {}),
  });
  return {
    label: TTS_ENGINE_LABEL[args.engine],
    async prepare(text) {
      if (!stream) {
        const r = await args.post<{
          pcmBase64: string;
          sampleRate: number;
          costUsd: number | null;
        }>('/api/voice/direct/speak', request(text, false));
        args.meter.ttsRequests += 1;
        args.meter.ttsCharacters += text.length;
        meterCost(args.meter, r.costUsd);
        const pcm = bytesToPcm16(base64ToBytes(r.pcmBase64));
        args.meter.ttsAudioSeconds += pcm.length / r.sampleRate;
        return {
          ...play!(pcm, r.sampleRate),
          audioMs: Promise.resolve((pcm.length / r.sampleRate) * 1000),
        };
      }
      return prepareStreamed(args, stream, request(text, true), text.length);
    },
  };
}

/**
 * One piece of a reply, made as a stream. Resolves with the piece as soon as
 * its first audio chunk is in (an engine that fails before that rejects here);
 * the rest keeps arriving into a buffer meanwhile, so a prefetched piece is
 * ready the moment its turn comes. Playing it plays the buffer and then the
 * live audio; a stream that dies part-way rejects `play()` with the reason.
 */
async function prepareStreamed(
  args: { meter: DirectCallMeter },
  stream: { post: DirectCallStreamPost; player: PcmStreamPlayer },
  body: object,
  characters: number,
): Promise<PreparedSpeech> {
  const abort = new AbortController();
  const lines = stream.post('/api/voice/direct/speak', body, abort.signal)[Symbol.asyncIterator]();
  const next = async (): Promise<SpeakLine> => {
    const r = await lines.next();
    if (r.done) throw new Error('the audio stream ended without finishing');
    return speakLine(r.value);
  };
  let first: SpeakLine;
  try {
    first = await next();
    if (first.kind === 'done') throw new Error('it returned no audio');
  } catch (e) {
    abort.abort();
    throw e;
  }
  args.meter.ttsRequests += 1;
  args.meter.ttsCharacters += characters;

  const sampleRate = first.sampleRate;
  const buffered: Int16Array[] = [];
  // Changed from the reader and from the player's calls, so held on one object.
  let allArrived!: (audioMs: number) => void;
  const audioMs = new Promise<number>((r) => (allArrived = r));
  let samples = 0;
  const st = {
    playback: null as PcmPlayback | null,
    ended: false,
    error: null as Error | null,
    stopped: false,
    settle: null as { resolve: () => void; reject: (e: Error) => void } | null,
  };

  const take = (pcm: Int16Array): void => {
    args.meter.ttsAudioSeconds += pcm.length / sampleRate;
    samples += pcm.length;
    if (st.playback) st.playback.write(pcm);
    else buffered.push(pcm);
  };
  take(first.pcm);

  void (async () => {
    try {
      for (;;) {
        const line = await next();
        if (line.kind === 'done') {
          meterCost(args.meter, line.costUsd);
          break;
        }
        if (st.stopped) return;
        take(line.pcm);
      }
      if (st.stopped) return;
      st.ended = true;
      allArrived((samples / sampleRate) * 1000);
      if (st.playback && st.settle) {
        const s = st.settle;
        st.playback.finish().then(s.resolve, s.reject);
      }
    } catch (e) {
      if (st.stopped) return;
      st.error = e as Error;
      st.playback?.stop();
      st.settle?.reject(st.error);
    }
  })();

  return {
    audioMs,
    async play() {
      if (st.stopped) return;
      if (st.error) throw st.error;
      const pb = stream.player.open(sampleRate);
      st.playback = pb;
      for (const b of buffered) pb.write(b);
      buffered.length = 0;
      if (st.ended) {
        await pb.finish();
        return;
      }
      await new Promise<void>((resolve, reject) => {
        st.settle = { resolve, reject };
      });
    },
    stop() {
      if (st.stopped) return;
      st.stopped = true;
      // Hung up before the engine finished: the host stops it, and what it would have cost is not known.
      if (!st.ended) {
        abort.abort();
        meterCost(args.meter, null);
      }
      st.playback?.stop();
      st.settle?.resolve();
    },
  };
}

/** The part of a chat's timeline entry a direct call reads: the web's and the phone's entries both fit it. */
export interface ReplyEntry {
  seq: number;
  kind: string;
  role?: string | undefined;
  content?: string | undefined;
  /** The message is still arriving. */
  streaming?: boolean | undefined;
  /** A tool call's or result's tool, and the call they share. */
  tool?: string | undefined;
  callId?: string | undefined;
}

/**
 * Where a call joining the chat starts reading from. An idle chat: after its
 * last entry, `lastSeq`, so only replies to come are read; the transcript this
 * surface holds may not have loaded yet, so its end is not the chat's. A chat
 * whose agent is already replying: after the user's turn it is answering, so
 * the reply in flight is read from its start rather than skipped.
 */
export function replyStartSeq(
  list: readonly ReplyEntry[],
  running: boolean,
  lastSeq: number,
): number {
  if (!running) return lastSeq;
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i]!;
    if (e.kind === 'message' && e.role === 'user') return e.seq;
  }
  // No turn being answered is on the timeline, so the reply in flight is not
  // one this call can attribute to anyone: skip it like an idle chat would.
  return lastSeq;
}

/**
 * Hand the call the agent's reply as the chat's timeline holds it now: every
 * assistant message after `afterSeq`, whole or still streaming. Tool calls and
 * their results are other kinds of entry and are never read. Safe to call on
 * every change of the store; the call reads only what it has not read.
 */
export function feedAgentReply(
  call: Pick<DirectCall, 'agentText'>,
  list: readonly ReplyEntry[] | undefined,
  afterSeq: number,
): void {
  if (!list) return;
  list.forEach((e) => {
    if (e.seq <= afterSeq || e.kind !== 'message' || e.role !== 'assistant') return;
    call.agentText(e.seq, e.content ?? '', e.streaming !== true);
  });
}
export * from './jitter-buffer.js';

/**
 * Put the agent's tool calls and their results in the call's trace, each with
 * the time this surface saw it, so a silent stretch of a call can be laid
 * against what the agent was doing. `seen` holds what was already traced; keep
 * one per call. Safe to call on every change of the store.
 */
export function traceAgentTools(
  call: Pick<DirectCall, 'note'>,
  list: readonly ReplyEntry[] | undefined,
  seen: Set<string>,
): void {
  if (!list) return;
  for (const e of list) {
    if (e.kind !== 'tool_call' && e.kind !== 'tool_result') continue;
    const key = `${e.kind}:${e.callId ?? e.seq}`;
    if (seen.has(key)) continue;
    seen.add(key);
    call.note(`agent ${e.kind === 'tool_call' ? 'started' : 'finished'} ${e.tool ?? 'a tool'}`);
  }
}
