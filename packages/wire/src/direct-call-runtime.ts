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
// and nothing is answered by another engine.

import {
  createUtteranceSegmenter,
  isPhantomTranscript,
  speechMs,
  type UtteranceSegmenterOptions,
} from './utterance-segmenter.js';
import {
  completeSentencesEnd,
  speakablePieces,
  STT_ENGINE_LABEL,
  TTS_ENGINE_LABEL,
  type CloudSttEngine,
  type CloudTtsEngine,
  type DirectTtsSound,
  type ResolvedDirectCall,
} from './direct-call.js';
import type { LiveCallCost } from './audio.js';
import { TURN_CHECK_PAUSE_MS, TURN_COMPLETE } from './smart-turn.js';

export const DIRECT_CALL_SAMPLE_RATE = 16000;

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
}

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

export interface DirectCallEngines {
  stt: DirectSpeechToText;
  tts: DirectTextToSpeech;
  turn: DirectTurnDetector;
}

export interface DirectCallOptions {
  /** Send the words as the user's turn, tagged voice; mid-turn it queues. */
  sendTurn(text: string): Promise<void>;
  /** Quiet this long ends an utterance whatever Smart Turn says (`dictationPauseSeconds`). */
  longPauseMs: number;
  /** Ask Smart Turn at each short pause (`dictationTurnDetection`); off: the long pause alone decides. */
  detectTurns: boolean;
  segmenter?: Omit<UtteranceSegmenterOptions, 'sampleRate' | 'silenceMs' | 'pauseMs' | 'onPause'>;
  /** Clock for the agent-working timer (tests). */
  now?: () => number;
  /**
   * One line per stage of a turn, with how long it took: reading the words,
   * sending them, the reply's first text, each piece made, the first sound.
   * For finding where a slow call spends its time.
   */
  onTiming?: (line: string) => void;
}

/** What the line is doing now, for the call bar. */
export interface DirectCallStatus {
  line: 'listening' | 'hearing' | 'sending' | 'working' | 'speaking';
  /** When the chat agent started working, while it is. */
  workingSince: number | null;
  /** The last engine failure, naming the engine; cleared by that engine's next success. */
  failure: string | null;
  /** Interim: utterances read or being sent, not yet delivered. */
  pending: number;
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
  setMuted(muted: boolean): void;
  status(): DirectCallStatus;
  /** Stop listening and reading; nothing more is sent. */
  end(): void;
}

export function startDirectCall(
  engines: DirectCallEngines,
  opts: DirectCallOptions,
  onStatus: (s: DirectCallStatus) => void,
): DirectCall {
  const now = opts.now ?? Date.now;
  let ended = false;
  let muted = false;
  let pending = 0;
  let workingSince: number | null = null;
  let failure: { engine: string; message: string } | null = null;
  let speaking = false;
  let sendChain: Promise<void> = Promise.resolve();
  const timing = opts.onTiming ?? ((): void => undefined);
  /** When the last turn reached the chat, until its reply's first sound is timed. */
  let sentAt: number | null = null;
  /** Its reply's first text, once it has arrived. */
  let replyTextAt: number | null = null;

  const segmenter = createUtteranceSegmenter({
    ...opts.segmenter,
    sampleRate: DIRECT_CALL_SAMPLE_RATE,
    silenceMs: opts.longPauseMs,
    ...(opts.detectTurns
      ? {
          pauseMs: TURN_CHECK_PAUSE_MS,
          onPause: (pcm: Int16Array, seq: number): void => {
            engines.turn.probability(pcm).then(
              (p) => {
                succeeded(engines.turn.label);
                if (ended || p < TURN_COMPLETE) return;
                const utterance = segmenter.cut(seq);
                if (utterance) deliver(utterance);
              },
              (e: Error) => fail(engines.turn.label, e),
            );
          },
        }
      : {}),
  });

  function status(): DirectCallStatus {
    const line: DirectCallStatus['line'] = speaking
      ? 'speaking'
      : segmenter.speaking
        ? 'hearing'
        : pending > 0
          ? 'sending'
          : workingSince !== null
            ? 'working'
            : 'listening';
    return {
      line,
      workingSince,
      failure: failure ? `${failure.engine} failed — ${failure.message}` : null,
      pending,
    };
  }
  let last = '';
  function emit(): void {
    if (ended) return;
    const s = status();
    const key = JSON.stringify(s);
    if (key === last) return;
    last = key;
    onStatus(s);
  }
  function fail(engine: string, e: Error): void {
    if (ended) return;
    failure = { engine, message: e.message };
    emit();
  }
  function succeeded(engine: string): void {
    if (failure?.engine === engine) {
      failure = null;
      emit();
    }
  }

  // ---- speech in: utterance → words → the user's turn, strictly in order ----
  function deliver(pcm: Int16Array): void {
    pending++;
    emit();
    const cutAt = now();
    const read = engines.stt.transcribe(pcm).then(
      (t) => {
        timing(
          `transcribe ${now() - cutAt}ms for ${(pcm.length / DIRECT_CALL_SAMPLE_RATE).toFixed(1)}s of audio`,
        );
        succeeded(engines.stt.label);
        return t.trim();
      },
      (e: Error) => {
        fail(engines.stt.label, e);
        return '';
      },
    );
    sendChain = sendChain.then(async () => {
      try {
        const text = await read;
        if (ended || !text) return;
        if (isPhantomTranscript(text, speechMs(pcm, DIRECT_CALL_SAMPLE_RATE))) return;
        const sendAt = now();
        await opts.sendTurn(text);
        sentAt = now();
        replyTextAt = null;
        timing(`send ${sentAt - sendAt}ms; ${sentAt - cutAt}ms from the end of speech`);
        succeeded('Sending');
      } catch (e) {
        fail('Sending', e as Error);
      } finally {
        pending--;
        emit();
      }
    });
  }

  // ---- speech out: the reply's sentences, made as they complete and played in order ----
  // At most this many pieces are being made ahead of the one playing.
  const LOOKAHEAD = 2;
  interface Item {
    text: string;
    prepared: Promise<PreparedSpeech> | null;
    /** The first piece read after a turn was sent: its first sound is timed. */
    first: boolean;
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

  function prefetch(): void {
    for (const item of items.slice(0, LOOKAHEAD)) {
      if (item.prepared) continue;
      const askedAt = now();
      item.prepared = engines.tts.prepare(item.text);
      item.prepared.then(
        () => timing(`speak ${now() - askedAt}ms for ${item.text.length} characters`),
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
    if (speaking) {
      speaking = false;
      emit();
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
        prefetch();
        if (item.first && sentAt !== null) {
          timing(`first sound ${now() - sentAt}ms after the turn was sent`);
          sentAt = null;
        }
        current = piece;
        try {
          await piece.play();
        } catch (e) {
          if (gen === generation) {
            fail(engines.tts.label, e as Error);
            floor = Math.max(floor, lastKey);
            dropQueue();
          }
          return;
        }
        if (current === piece) current = null;
      }
    } finally {
      pumping = false;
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

  function agentText(key: number, text: string, final: boolean): void {
    if (ended || key <= floor) return;
    lastKey = Math.max(lastKey, key);
    const done = consumed.get(key) ?? 0;
    if (done >= text.length) return;
    const raw = text.slice(done);
    if (sentAt !== null && replyTextAt === null) {
      replyTextAt = now();
      timing(`reply text ${replyTextAt - sentAt}ms after the turn was sent`);
    }
    const cut = final ? raw.length : completeSentencesEnd(raw);
    if (cut === 0) return;
    consumed.set(key, done + cut);
    const pieces = speakablePieces(raw.slice(0, cut));
    if (pieces.length === 0) return;
    const timeFirst = sentAt !== null && !items.some((i) => i.first);
    items.push(...pieces.map((t, i) => ({ text: t, prepared: null, first: timeFirst && i === 0 })));
    if (timeFirst && replyTextAt !== null) {
      timing(`first sentence ${now() - replyTextAt}ms after the reply's first text`);
    }
    prefetch();
    void pump();
  }

  return {
    pushPcm(pcm) {
      if (ended || muted) return;
      const wasSpeaking = segmenter.speaking;
      const utterance = segmenter.push(pcm);
      if (!wasSpeaking && segmenter.speaking && speaking) stopReading();
      if (utterance) deliver(utterance);
      if (wasSpeaking !== segmenter.speaking) emit();
    },
    setAgentWorking(working, since) {
      const next = working ? (workingSince ?? since ?? now()) : null;
      if (next === workingSince) return;
      workingSince = next;
      emit();
    },
    agentText,
    setMuted(m) {
      muted = m;
      if (m) segmenter.flush();
      emit();
    },
    status,
    end() {
      if (ended) return;
      stopReading();
      ended = true;
    },
  };
}

// ---- Cloud engines, reached through the chat's host (the same on every surface) ----

/** The surface's authenticated JSON POST; rejects with the server's message on a non-2xx. */
export type DirectCallPost = <T>(path: string, body: object) => Promise<T>;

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
}): Promise<void> {
  await args.post('/api/voice/direct/start', { chatId: args.chatId });
}

/**
 * Tell the chat's host the call has ended, with what its cloud engines were
 * sent, so it costs the call and writes its line into the chat. Every direct
 * call ends this way, on-device engines too.
 */
export async function reportDirectCallEnd(args: {
  post: DirectCallPost;
  chatId: string;
  startedAt: number;
  call: Pick<ResolvedDirectCall, 'stt' | 'tts'>;
  meter: DirectCallMeter;
}): Promise<void> {
  await args.post('/api/voice/direct/end', {
    chatId: args.chatId,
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

export function cloudTextToSpeech(args: {
  post: DirectCallPost;
  chatId: string;
  engine: CloudTtsEngine;
  model: string;
  voice: string;
  sound: DirectTtsSound;
  meter: DirectCallMeter;
  /** The surface's own player for 24 kHz PCM16. */
  play: (pcm: Int16Array, sampleRate: number) => PreparedSpeech;
}): DirectTextToSpeech {
  return {
    label: TTS_ENGINE_LABEL[args.engine],
    async prepare(text) {
      const r = await args.post<{ pcmBase64: string; sampleRate: number; costUsd: number | null }>(
        '/api/voice/direct/speak',
        {
          chatId: args.chatId,
          engine: args.engine,
          model: args.model,
          voice: args.voice,
          sound: args.sound,
          text,
        },
      );
      args.meter.ttsRequests += 1;
      args.meter.ttsCharacters += text.length;
      meterCost(args.meter, r.costUsd);
      const pcm = bytesToPcm16(base64ToBytes(r.pcmBase64));
      args.meter.ttsAudioSeconds += pcm.length / r.sampleRate;
      return args.play(pcm, r.sampleRate);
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
}

/**
 * Where a call joining the chat starts reading from. An idle chat: after its
 * last entry, so only replies to come are read. A chat whose agent is already
 * replying: after the user's turn it is answering, so the reply in flight is
 * read from its start rather than skipped.
 */
export function replyStartSeq(list: readonly ReplyEntry[] | undefined, running: boolean): number {
  if (!list || list.length === 0) return 0;
  if (!running) return list[list.length - 1]!.seq;
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i]!;
    if (e.kind === 'message' && e.role === 'user') return e.seq;
  }
  // No turn being answered is on the timeline, so the reply in flight is not
  // one this call can attribute to anyone: skip it like an idle chat would.
  return list[list.length - 1]!.seq;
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
  list.forEach((e, i) => {
    if (e.seq <= afterSeq || e.kind !== 'message' || e.role !== 'assistant') return;
    call.agentText(i, e.content ?? '', e.streaming !== true);
  });
}
