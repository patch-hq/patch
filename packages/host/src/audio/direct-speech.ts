// A direct call's cloud speech (spec/07 § Direct calls). The call runs on the
// device, but a cloud engine's key lives on the chat's host, so the device sends
// one utterance to be read, or one piece of the reply to be spoken, through the
// server to here. Each request names its engine and model and runs on exactly
// that; a failure names the engine and is never answered by another.

import { readKey, type KeySource } from './keySource.js';
import type { Logger } from 'pino';
import {
  DEEPGRAM_STT_MODEL,
  HOST_TTS_MODEL,
  isHostTtsEngine,
  type DirectTtsSound,
  type CloudSttEngine,
  type HostTtsEngine,
} from '@patch/wire/direct-call';
import { DEFAULT_LOGPROB_THRESHOLD, DEFAULT_NO_SPEECH_THRESHOLD } from '@patch/wire/silero-vad';
import { ProviderLimitError } from './providerLimits.js';
import { providerFetch, ProviderRefusal } from './providerRefusal.js';
import { speechOf, type VerboseTranscription } from './stt-confidence.js';
import { withoutSymbols } from './speechText.js';
import type { TtsBackend } from './tts.js';
import { billedSeconds, directSttUsd, directTtsUsd, type SpeechPrices } from './voiceCost.js';
import type {
  PatchVoiceDirectSpeakRequestEvent,
  PatchVoiceDirectTranscribeRequestEvent,
  WireEvent,
} from '@patch/wire';

const GROQ_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const ELEVENLABS_URL = 'https://api.elevenlabs.io';
const OPENAI_TRANSCRIBE_URL = 'https://api.openai.com/v1/audio/transcriptions';
const OPENAI_SPEECH_URL = 'https://api.openai.com/v1/audio/speech';
const DEEPGRAM_LISTEN_URL = 'https://api.deepgram.com/v1/listen';
const DEEPINFRA_TRANSCRIBE_URL = 'https://api.deepinfra.com/v1/openai/audio/transcriptions';
const DEFAULT_GROQ_MODEL = 'whisper-large-v3-turbo';
const DEFAULT_OPENAI_STT_MODEL = 'gpt-4o-mini-transcribe';
const DEFAULT_SCRIBE_MODEL = 'scribe_v2';

export interface DirectSpeechDeps {
  /** The key this host holds for a provider right now, read per request. */
  key: (provider: 'groq' | 'elevenlabs' | 'openai' | 'deepgram' | 'deepinfra') => KeySource;
  /**
   * The host's own speech engine for a direct call that names one (Gemini,
   * Deepgram, Cartesia, Google Cloud): the same engine, key and voices as the
   * account's speech everywhere else. Read per request.
   */
  ttsBackend?: (engine: HostTtsEngine | 'deepinfra') => TtsBackend;
  /** What DeepInfra charges for a model, as this host last read it. */
  prices?: SpeechPrices;
  /** The direct call open on a chat, by its call id, so a line can be read against its call. */
  callOn?: (chatId: string) => string | undefined;
  /** The account's `sttNoSpeechThreshold`, read per request; undefined is Whisper's default. */
  noSpeechThreshold?: () => number | undefined;
  /** The account's `sttLogprobThreshold`, read per request; undefined is Whisper's default. */
  logprobThreshold?: () => number | undefined;
  fetchImpl?: typeof fetch;
  logger: Pick<Logger, 'warn' | 'info'>;
}

type ErrorCode = 'key_missing' | 'engine_failed' | 'internal';

class DirectSpeechError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const KEY_NAME = {
  groq: 'Groq',
  elevenlabs: 'ElevenLabs',
  openai: 'OpenAI',
  deepgram: 'Deepgram',
  deepinfra: 'DeepInfra',
} as const;

async function needKey(deps: DirectSpeechDeps, provider: keyof typeof KEY_NAME): Promise<string> {
  const k = await readKey(deps.key(provider));
  if (k === undefined) {
    throw new DirectSpeechError(
      'key_missing',
      `The account has no ${KEY_NAME[provider]} key. Add it in Settings → Connected services.`,
    );
  }
  return k;
}

/** Which call and clip a transcription line is about. */
function transcribeScope(
  req: Pick<PatchVoiceDirectTranscribeRequestEvent, 'chatId' | 'audioBase64'>,
  deps: DirectSpeechDeps,
): { chatId: string; callId: string | undefined; clipSeconds: number } {
  return {
    chatId: req.chatId,
    callId: deps.callOn?.(req.chatId),
    clipSeconds: Number(wavSeconds(req.audioBase64).toFixed(2)),
  };
}

/** Read one utterance (16 kHz mono WAV) with the chosen cloud engine. */
export async function directTranscribe(
  req: Pick<PatchVoiceDirectTranscribeRequestEvent, 'chatId' | 'engine' | 'model' | 'audioBase64'>,
  deps: DirectSpeechDeps,
): Promise<string> {
  const f = deps.fetchImpl ?? fetch;
  const clip = transcribeScope(req, deps);
  const wav = new Blob([Buffer.from(req.audioBase64, 'base64')], { type: 'audio/wav' });
  const form = new FormData();
  form.append('file', wav, 'utterance.wav');
  if (req.engine === 'groq' || req.engine === 'openai') {
    // Groq's endpoint is OpenAI's: the same form, the same answer.
    const groq = req.engine === 'groq';
    const key = await needKey(deps, req.engine);
    form.append('language', 'en');
    form.append('temperature', '0');
    const model = req.model ?? (groq ? DEFAULT_GROQ_MODEL : DEFAULT_OPENAI_STT_MODEL);
    // Only Whisper models answer `verbose_json`, whose segments carry the model's own
    // `no_speech_prob`. OpenAI documents `json` as the only format of its gpt-4o
    // transcribe models, so those are read as they come, unfiltered.
    const verbose = groq || model === 'whisper-1';
    form.set('model', model);
    form.append('response_format', verbose ? 'verbose_json' : 'json');
    const res = await providerFetch(
      groq ? 'Groq' : 'OpenAI',
      f,
      groq ? GROQ_URL : OPENAI_TRANSCRIBE_URL,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${key}` },
        body: form,
      },
    );
    const body = (await res.json()) as VerboseTranscription;
    if (typeof body.text !== 'string') {
      throw new DirectSpeechError('engine_failed', 'the answer had no text');
    }
    if (!verbose) return body.text.trim();
    try {
      const read = speechOf(req.engine, body, {
        noSpeech: deps.noSpeechThreshold?.() ?? DEFAULT_NO_SPEECH_THRESHOLD,
        logprob: deps.logprobThreshold?.() ?? DEFAULT_LOGPROB_THRESHOLD,
      });
      for (const r of read.rejected) {
        deps.logger.warn(
          { ...clip, engine: req.engine, ...r },
          'direct call: segment dropped, the model does not believe it is speech',
        );
      }
      // What the model scored every segment, so a word nobody said can be told by its numbers.
      deps.logger.info(
        { ...clip, engine: req.engine, model, segments: read.scored },
        'direct call: speech to text scored',
      );
      return read.text;
    } catch (err) {
      throw new DirectSpeechError('engine_failed', (err as Error).message);
    }
  }
  if (req.engine === 'deepinfra') {
    const key = await needKey(deps, 'deepinfra');
    if (req.model === undefined) {
      throw new DirectSpeechError('engine_failed', 'no DeepInfra model is chosen');
    }
    form.set('model', req.model);
    const res = await providerFetch('DeepInfra', f, DEEPINFRA_TRANSCRIBE_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}` },
      body: form,
    });
    const body = (await res.json()) as { text?: unknown };
    if (typeof body.text !== 'string') {
      throw new DirectSpeechError('engine_failed', 'the answer had no text');
    }
    return body.text.trim();
  }
  if (req.engine === 'deepgram') {
    const key = await needKey(deps, 'deepgram');
    const url = `${DEEPGRAM_LISTEN_URL}?${new URLSearchParams({
      model: req.model ?? DEEPGRAM_STT_MODEL,
      language: 'en',
      smart_format: 'true',
    })}`;
    const res = await providerFetch('Deepgram', f, url, {
      method: 'POST',
      headers: { authorization: `Token ${key}`, 'content-type': 'audio/wav' },
      body: wav,
    });
    const body = (await res.json()) as {
      results?: { channels?: Array<{ alternatives?: Array<{ transcript?: unknown }> }> };
    };
    const text = body.results?.channels?.[0]?.alternatives?.[0]?.transcript;
    if (typeof text !== 'string') {
      throw new DirectSpeechError('engine_failed', 'the answer had no text');
    }
    return text.trim();
  }
  const key = await needKey(deps, 'elevenlabs');
  form.append('model_id', req.model ?? DEFAULT_SCRIBE_MODEL);
  const res = await providerFetch('ElevenLabs', f, `${ELEVENLABS_URL}/v1/speech-to-text`, {
    method: 'POST',
    headers: { 'xi-api-key': key },
    body: form,
  });
  const body = (await res.json()) as { text?: unknown };
  if (typeof body.text !== 'string') {
    throw new DirectSpeechError('engine_failed', 'the answer had no text');
  }
  return body.text.trim();
}

/** The `[tags]` in a tone, which an ElevenLabs v3 model takes as audio tags. */
export function audioTags(tone: string | undefined): string {
  return (tone?.match(/\[[^\]\n]{1,40}\]/g) ?? []).join(' ');
}

/** ElevenLabs' own voice settings from the device's sound controls; absent ones are left to the voice. */
export function elevenLabsVoiceSettings(sound: DirectTtsSound): Record<string, number> {
  const out: Record<string, number> = {};
  if (sound.stability !== undefined) out['stability'] = sound.stability;
  if (sound.similarity !== undefined) out['similarity_boost'] = sound.similarity;
  if (sound.style !== undefined) out['style'] = sound.style;
  if (sound.speed !== undefined) out['speed'] = sound.speed;
  return out;
}

type SpeakReq = Pick<
  PatchVoiceDirectSpeakRequestEvent,
  'engine' | 'model' | 'voice' | 'sound' | 'text'
>;

/** One piece spoken by one of the host's own engines, which holds its key and voice list. */
async function* hostSpeak(
  req: SpeakReq & { engine: HostTtsEngine | 'deepinfra' },
  deps: DirectSpeechDeps,
  signal: AbortSignal,
): AsyncGenerator<Buffer> {
  if (!deps.ttsBackend) {
    throw new DirectSpeechError('internal', 'this host has no speech engines running');
  }
  if (req.engine !== 'deepinfra' && req.model !== HOST_TTS_MODEL[req.engine]) {
    throw new DirectSpeechError(
      'engine_failed',
      `it speaks with ${HOST_TTS_MODEL[req.engine]}, not ${req.model}`,
    );
  }
  const synth = await deps
    .ttsBackend(req.engine)
    .synthesize(withoutSymbols(req.text), req.voice, { model: req.model });
  // A stop reaches the engine at once, whether it is between chunks or waiting on one.
  const onAbort = (): void => void synth.cancel().catch(() => undefined);
  if (signal.aborted) onAbort();
  else signal.addEventListener('abort', onAbort, { once: true });
  try {
    for await (const chunk of synth.iterator) {
      if (signal.aborted) return;
      yield Buffer.from(chunk.pcm.buffer, chunk.pcm.byteOffset, chunk.pcm.byteLength);
    }
  } catch (err) {
    if (signal.aborted) return;
    await synth.cancel().catch(() => undefined);
    if (err instanceof ProviderRefusal || err instanceof ProviderLimitError) throw err;
    throw new DirectSpeechError('engine_failed', (err as Error).message);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/** A response body's bytes as they arrive; a stop cancels the request itself. */
async function* bodyChunks(res: Response): AsyncGenerator<Buffer> {
  if (!res.body) throw new DirectSpeechError('engine_failed', 'the answer had no audio');
  try {
    for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
      yield Buffer.from(part.buffer, part.byteOffset, part.byteLength);
    }
  } catch (err) {
    if (err instanceof DirectSpeechError) throw err;
    throw new DirectSpeechError(
      'engine_failed',
      `the audio stream broke — ${(err as Error).message}`,
    );
  }
}

/**
 * Speak one piece of a reply with the chosen cloud engine, as 24 kHz mono PCM16
 * chunks in the order the engine makes them. `signal` stops the engine; a
 * stopped speak just ends. Every chunk is a whole number of samples.
 */
export async function* directSpeakStream(
  req: SpeakReq,
  deps: DirectSpeechDeps,
  signal: AbortSignal = new AbortController().signal,
): AsyncGenerator<Buffer> {
  const f = deps.fetchImpl ?? fetch;
  let raw: AsyncGenerator<Buffer>;
  if (isHostTtsEngine(req.engine) || req.engine === 'deepinfra') {
    raw = hostSpeak({ ...req, engine: req.engine }, deps, signal);
  } else if (req.engine === 'elevenlabs') {
    const key = await needKey(deps, 'elevenlabs');
    const tags = req.model.startsWith('eleven_v3') ? audioTags(req.sound.tone) : '';
    const settings = elevenLabsVoiceSettings(req.sound);
    const res = await providerFetch(
      'ElevenLabs',
      f,
      `${ELEVENLABS_URL}/v1/text-to-speech/${encodeURIComponent(req.voice)}/stream?output_format=pcm_24000`,
      {
        method: 'POST',
        headers: { 'xi-api-key': key, 'content-type': 'application/json' },
        body: JSON.stringify({
          text: tags ? `${tags} ${req.text}` : req.text,
          model_id: req.model,
          ...(Object.keys(settings).length > 0 ? { voice_settings: settings } : {}),
        }),
        signal,
      },
    );
    raw = bodyChunks(res);
  } else {
    const key = await needKey(deps, 'openai');
    const res = await providerFetch('OpenAI', f, OPENAI_SPEECH_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: req.model,
        voice: req.voice,
        input: req.text,
        response_format: 'pcm',
        ...(req.sound.speed !== undefined ? { speed: req.sound.speed } : {}),
        // Only the gpt-4o TTS models take instructions; tone is sent as written.
        ...(req.sound.tone && !req.model.startsWith('tts-')
          ? { instructions: req.sound.tone }
          : {}),
      }),
      signal,
    });
    raw = bodyChunks(res);
  }
  // A network read can end mid-sample: carry the odd byte into the next chunk.
  let carry: Buffer | null = null;
  try {
    for await (const part of raw) {
      if (signal.aborted) return;
      const buf: Buffer = carry ? Buffer.concat([carry, part]) : part;
      const whole = buf.byteLength - (buf.byteLength % 2);
      carry = whole < buf.byteLength ? buf.subarray(whole) : null;
      if (whole > 0) yield buf.subarray(0, whole);
    }
  } catch (err) {
    if (signal.aborted) return;
    throw err;
  }
  if (carry && !signal.aborted) {
    throw new DirectSpeechError('engine_failed', 'the audio ended part-way through a sample');
  }
}

/** Speak one piece with the chosen cloud engine and return all of it: 24 kHz mono PCM16. */
export async function directSpeak(req: SpeakReq, deps: DirectSpeechDeps): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of directSpeakStream(req, deps)) parts.push(part);
  return Buffer.concat(parts);
}

const defaultSttModel = (engine: CloudSttEngine): string =>
  engine === 'groq'
    ? DEFAULT_GROQ_MODEL
    : engine === 'deepgram'
      ? DEEPGRAM_STT_MODEL
      : engine === 'openai'
        ? DEFAULT_OPENAI_STT_MODEL
        : engine === 'deepinfra'
          ? ''
          : DEFAULT_SCRIBE_MODEL;

/** Length of a 16 kHz mono PCM16 WAV the device sent: its bytes after the 44-byte header. */
function wavSeconds(audioBase64: string): number {
  const bytes = Buffer.byteLength(audioBase64, 'base64');
  return Math.max(0, bytes - 44) / (16_000 * 2);
}

/** A provider's refusal goes as its plain reason (the surface names the engine); its own words stay in the log. */
function errorOf(err: unknown): {
  error: { code: ErrorCode; message: string; retryAfterMs?: number };
  said?: string;
} {
  if (err instanceof ProviderRefusal) {
    const { reason: message, retryAfterMs, said } = err;
    return {
      error: {
        code: 'engine_failed',
        message,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      },
      ...(said !== undefined ? { said } : {}),
    };
  }
  if (err instanceof DirectSpeechError) return { error: { code: err.code, message: err.message } };
  if (err instanceof ProviderLimitError)
    return { error: { code: 'engine_failed', message: err.message } };
  return { error: { code: 'internal', message: (err as Error).message } };
}

/** Answer a `patch.voice.direct_transcribe_request`; every failure is answered with its reason. */
export async function handleDirectTranscribe(
  event: PatchVoiceDirectTranscribeRequestEvent,
  deps: DirectSpeechDeps,
  sender: (e: WireEvent) => void,
): Promise<void> {
  try {
    const transcript = await directTranscribe(event, deps);
    sender({
      type: 'patch.voice.direct_transcribe_response',
      requestId: event.requestId,
      ok: true,
      transcript,
      costUsd: directSttUsd(
        event.engine,
        event.model ?? defaultSttModel(event.engine),
        billedSeconds(event.engine, wavSeconds(event.audioBase64)),
        deps.prices,
      ),
    });
  } catch (err) {
    const { error, said } = errorOf(err);
    deps.logger.warn(
      { ...transcribeScope(event, deps), ...error, said, engine: event.engine },
      'direct call: transcription failed',
    );
    sender({
      type: 'patch.voice.direct_transcribe_response',
      requestId: event.requestId,
      ok: false,
      error,
    });
  }
}

/** Streamed speaks in flight, by request id, so a cancel can stop the engine. */
const inflightSpeaks = new Map<string, AbortController>();

/** The device stopped listening to a streamed speak (`patch.voice.direct_speak_cancel`). */
export function cancelDirectSpeak(requestId: string): void {
  inflightSpeaks.get(requestId)?.abort();
}

/** Answer a `patch.voice.direct_speak_request`; every failure is answered with its reason. */
export async function handleDirectSpeak(
  event: PatchVoiceDirectSpeakRequestEvent,
  deps: DirectSpeechDeps,
  sender: (e: WireEvent) => void,
): Promise<void> {
  const abort = new AbortController();
  const streaming = event.stream === true;
  if (streaming) inflightSpeaks.set(event.requestId, abort);
  try {
    let bytes = 0;
    const whole: Buffer[] = [];
    let seq = 0;
    for await (const part of directSpeakStream(event, deps, abort.signal)) {
      bytes += part.byteLength;
      if (streaming) {
        sender({
          type: 'patch.voice.direct_speak_chunk',
          requestId: event.requestId,
          seq: seq++,
          pcmBase64: part.toString('base64'),
        });
      } else {
        whole.push(part);
      }
    }
    // The device left: nobody is waiting for an answer, and nothing more is sent.
    if (abort.signal.aborted) return;
    if (bytes === 0) throw new DirectSpeechError('engine_failed', 'it returned no audio');
    sender({
      type: 'patch.voice.direct_speak_response',
      requestId: event.requestId,
      ok: true,
      ...(streaming ? {} : { pcmBase64: Buffer.concat(whole).toString('base64') }),
      costUsd: directTtsUsd(
        event.engine,
        event.model,
        event.text.length,
        bytes / 48_000,
        deps.prices,
      ),
    });
  } catch (err) {
    if (abort.signal.aborted) return;
    const { error, said } = errorOf(err);
    deps.logger.warn(
      {
        chatId: event.chatId,
        callId: deps.callOn?.(event.chatId),
        ...error,
        said,
        engine: event.engine,
      },
      'direct call: speech failed',
    );
    sender({
      type: 'patch.voice.direct_speak_response',
      requestId: event.requestId,
      ok: false,
      error,
    });
  } finally {
    inflightSpeaks.delete(event.requestId);
  }
}
