// ElevenLabs text-to-speech, one of the engines behind the shared `TtsBackend`
// interface (tts.ts), with the account's ElevenLabs key. Audio is PCM16 mono at
// 24 kHz (`pcm_24000`), handed on as it arrives.
//
// A reply (`openReply`, a voice call's turn) is ONE WebSocket to ElevenLabs'
// streaming-input API for the whole reply (socket-reply.ts): each sentence is
// sent the moment the model writes it, and with `auto_mode` ElevenLabs speaks
// each one as soon as it is complete rather than waiting to fill a buffer. One
// piece of text on its own (`synthesize`: an alert, read-aloud) is one HTTP
// request whose body streams the audio.
//
// Two models are chosen in Settings: the one calls speak with (it must open on
// the live stream) and the one for everything said outside a call (any model
// ElevenLabs lists). With none chosen, Flash v2.5 (ElevenLabs' lowest-latency
// model) for a conversation and the full model for an announcement.
//
// NO FALLBACK: no key, no voice, a refused request (bad key, quota spent) or a
// stream that dies part-way all throw, with the provider's own words. Nothing
// here ever reaches for Kokoro or another provider instead.

import { throwIfProviderLimit } from './providerLimits.js';
import type { Logger } from 'pino';
import { readKey, type KeySource } from './keySource.js';
import { socketReply, type SocketEvent } from './socket-reply.js';
import {
  bodyBytes,
  synthesisFromBytes,
  type SynthOptions,
  type TtsBackend,
  type TtsReply,
  type TtsSynthesis,
} from './tts.js';
import { speechCostUsd, type SpeechUsage } from './voiceCost.js';

export const ELEVENLABS_BASE_URL = 'https://api.elevenlabs.io';
export const ELEVENLABS_WS_URL = 'wss://api.elevenlabs.io';
/** Lowest-latency model: conversation turns, where the first audio matters. */
export const ELEVENLABS_LIVE_MODEL = 'eleven_flash_v2_5';
/** Full-quality model: announcements and briefings, spoken once. */
export const ELEVENLABS_ANNOUNCE_MODEL = 'eleven_v4';

/** A speech model id, as ElevenLabs' own model list names it. */
export type ElevenLabsTtsModel = string;

/** Voice Design model: turns a description into candidate voices. */
export const ELEVENLABS_DESIGN_MODEL = 'eleven_ttv_v3';

/** One candidate voice from Voice Design, with a sample of it speaking. */
export interface DesignedVoicePreview {
  generatedVoiceId: string;
  /** mp3 sample, base64. */
  audioBase64: string;
  durationSecs?: number;
  text?: string;
}

/** A voice on the account, cloned and designed ones included. */
export interface ElevenLabsVoice {
  id: string;
  name: string;
  category?: string;
}

export interface CreateElevenLabsOptions {
  apiKey: KeySource;
  /** The model calls speak with, chosen in Settings and read per request; absent: the live default. */
  getModel?: () => ElevenLabsTtsModel | undefined;
  /** The model for speech outside a call, chosen in Settings and read per request; absent: the full default. */
  getSpeechModel?: () => ElevenLabsTtsModel | undefined;
  logger: Logger;
  /** Called once per accepted request, with what it will bill. */
  onUsage?: (usage: SpeechUsage) => void;
  /** Test seams. */
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  wsUrl?: string;
  now?: () => number;
}

export class ElevenLabsError extends Error {
  override readonly name = 'ElevenLabsError';
}

/** The provider's own explanation of a refusal, or the bare status. */
async function failureText(res: Response): Promise<string> {
  return refusalOf(res.status, await res.text().catch(() => ''));
}

/** Audio arrives base64 in JSON; `isFinal` is the end of the reply; an `error` or bare `message` is a refusal. */
function readElevenLabs(data: Buffer): SocketEvent {
  let msg: { audio?: string | null; isFinal?: boolean | null; error?: string; message?: string };
  try {
    msg = JSON.parse(data.toString()) as typeof msg;
  } catch {
    return { kind: 'error', message: `sent a message that is not JSON: ${data.toString()}` };
  }
  if (typeof msg.audio === 'string' && msg.audio !== '') {
    return { kind: 'audio', bytes: Buffer.from(msg.audio, 'base64') };
  }
  if (msg.isFinal === true) return { kind: 'done' };
  if (msg.error !== undefined || msg.message !== undefined) {
    return { kind: 'error', message: [msg.error, msg.message].filter(Boolean).join(': ') };
  }
  return { kind: 'ignore' };
}

/** The provider's explanation of a refused connection, from its JSON body. */
function refusalOf(status: number, body: string): string {
  let detail = body.slice(0, 300);
  try {
    const j = JSON.parse(body) as { detail?: { message?: string; status?: string } | string };
    if (typeof j.detail === 'string') detail = j.detail;
    else if (j.detail?.message) detail = `${j.detail.status ?? ''} ${j.detail.message}`.trim();
  } catch {
    // Not JSON: the raw text above stands.
  }
  return `HTTP ${status}${detail ? `: ${detail}` : ''}`;
}

const missingKey = (): ElevenLabsError =>
  new ElevenLabsError(
    'ElevenLabs is selected for speech but the account has no ElevenLabs key. Set it in Settings → Connected services.',
  );

export class ElevenLabsBackend implements TtsBackend {
  readonly id = 'elevenlabs' as const;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly wsUrl: string;
  private readonly now: () => number;

  constructor(private readonly opts: CreateElevenLabsOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.baseUrl = opts.baseUrl ?? ELEVENLABS_BASE_URL;
    this.wsUrl = opts.wsUrl ?? ELEVENLABS_WS_URL;
    this.now = opts.now ?? Date.now;
  }

  /** The model for `purpose`: the one chosen in Settings for it, else its default. */
  private model(opts?: SynthOptions): ElevenLabsTtsModel {
    return opts?.purpose === 'announce'
      ? (this.opts.getSpeechModel?.() ?? ELEVENLABS_ANNOUNCE_MODEL)
      : (this.opts.getModel?.() ?? ELEVENLABS_LIVE_MODEL);
  }

  private static voice(voice: string | undefined): string {
    if (voice === undefined || voice === '') {
      throw new ElevenLabsError(
        'ElevenLabs is selected for speech but no voice is chosen. Pick one in Settings → Voice.',
      );
    }
    return voice;
  }

  private usage(model: string, characters: number): void {
    this.opts.onUsage?.({
      kind: 'tts',
      provider: 'elevenlabs',
      model,
      characters,
      at: this.now(),
      usd: speechCostUsd(model, characters),
    });
  }

  /** One socket for the whole reply: sentences in as they are written, audio out as one stream. */
  openReply(voice?: string, opts?: SynthOptions): TtsReply {
    const key = readKey(this.opts.apiKey);
    if (key === undefined) throw missingKey();
    const voiceId = ElevenLabsBackend.voice(voice);
    const model = this.model({ purpose: 'live', ...opts });
    const query = new URLSearchParams({
      model_id: model,
      output_format: 'pcm_24000',
      // Speak each sentence as soon as it is complete instead of filling a buffer first.
      auto_mode: 'true',
      // The socket opens before the model has written anything: let it think.
      inactivity_timeout: '180',
    });
    const reply = socketReply({
      label: 'ElevenLabs',
      provider: 'elevenlabs',
      url: `${this.wsUrl}/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream-input?${query}`,
      headers: { 'xi-api-key': key },
      start: { text: ' ' },
      // Each piece of text ends with one space, as the API asks.
      speak: (sentence) => ({ text: `${sentence.trim()} ` }),
      end: { text: '' },
      read: readElevenLabs,
      refusal: refusalOf,
      makeError: (m) => new ElevenLabsError(m),
      bill: (characters) => this.usage(model, characters),
      logger: this.opts.logger,
      now: this.now,
      logContext: { model },
    });
    return { ...reply, model };
  }

  isReady(): boolean {
    return readKey(this.opts.apiKey) !== undefined;
  }

  async close(): Promise<void> {}

  /** Every voice on the account. Throws with the provider's reason on failure. */
  async listVoices(): Promise<ElevenLabsVoice[]> {
    const key = readKey(this.opts.apiKey);
    if (key === undefined) throw missingKey();
    const res = await this.fetchImpl(`${this.baseUrl}/v1/voices`, {
      headers: { 'xi-api-key': key },
    });
    if (!res.ok) {
      throw new ElevenLabsError(`ElevenLabs voice list failed: ${await failureText(res)}`);
    }
    const body = (await res.json()) as {
      voices?: { voice_id: string; name: string; category?: string }[];
    };
    if (!Array.isArray(body.voices)) {
      throw new ElevenLabsError('ElevenLabs voice list failed: response had no voices');
    }
    return body.voices.map((v) => ({
      id: v.voice_id,
      name: v.name,
      ...(v.category ? { category: v.category } : {}),
    }));
  }

  /**
   * Voice Design: ElevenLabs invents candidate voices from a written
   * description. Each preview is a short sample; nothing is kept on the
   * account until `saveDesignedVoice`. Spends credits, so it is recorded.
   */
  async designVoicePreviews(description: string): Promise<DesignedVoicePreview[]> {
    const key = readKey(this.opts.apiKey);
    if (key === undefined) throw missingKey();
    const res = await this.fetchImpl(`${this.baseUrl}/v1/text-to-voice/design`, {
      method: 'POST',
      headers: { 'xi-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({
        voice_description: description,
        model_id: ELEVENLABS_DESIGN_MODEL,
        auto_generate_text: true,
      }),
    });
    if (!res.ok)
      throw new ElevenLabsError(`ElevenLabs voice design failed: ${await failureText(res)}`);
    const body = (await res.json()) as {
      previews?: { generated_voice_id: string; audio_base_64: string; duration_secs?: number }[];
      text?: string;
    };
    if (!Array.isArray(body.previews) || body.previews.length === 0) {
      throw new ElevenLabsError('ElevenLabs voice design failed: response had no previews');
    }
    this.opts.onUsage?.({
      kind: 'tts',
      provider: 'elevenlabs',
      model: ELEVENLABS_DESIGN_MODEL,
      characters: (body.text ?? '').length,
      at: this.now(),
      usd: speechCostUsd(ELEVENLABS_DESIGN_MODEL, (body.text ?? '').length),
    });
    return body.previews.map((p) => ({
      generatedVoiceId: p.generated_voice_id,
      audioBase64: p.audio_base_64,
      ...(p.duration_secs !== undefined ? { durationSecs: p.duration_secs } : {}),
      ...(body.text !== undefined ? { text: body.text } : {}),
    }));
  }

  /** Keep a previewed voice on the account; returns the id the voice picker lists. */
  async saveDesignedVoice(args: {
    name: string;
    description: string;
    generatedVoiceId: string;
  }): Promise<ElevenLabsVoice> {
    const key = readKey(this.opts.apiKey);
    if (key === undefined) throw missingKey();
    const res = await this.fetchImpl(`${this.baseUrl}/v1/text-to-voice`, {
      method: 'POST',
      headers: { 'xi-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({
        voice_name: args.name,
        voice_description: args.description,
        generated_voice_id: args.generatedVoiceId,
      }),
    });
    if (!res.ok)
      throw new ElevenLabsError(`ElevenLabs voice save failed: ${await failureText(res)}`);
    const body = (await res.json()) as { voice_id?: string };
    if (typeof body.voice_id !== 'string') {
      throw new ElevenLabsError('ElevenLabs voice save failed: response had no voice_id');
    }
    return { id: body.voice_id, name: args.name, category: 'generated' };
  }

  async synthesize(text: string, voice?: string, opts?: SynthOptions): Promise<TtsSynthesis> {
    const key = readKey(this.opts.apiKey);
    if (key === undefined) throw missingKey();
    const voiceId = ElevenLabsBackend.voice(voice);
    const model = this.model(opts);
    const abort = new AbortController();
    let res: Response;
    try {
      res = await this.fetchImpl(
        `${this.baseUrl}/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream?output_format=pcm_24000`,
        {
          method: 'POST',
          headers: { 'xi-api-key': key, 'content-type': 'application/json' },
          body: JSON.stringify({ text, model_id: model }),
          signal: abort.signal,
        },
      );
    } catch (err) {
      throw new ElevenLabsError(`ElevenLabs request failed: ${(err as Error).message}`);
    }
    if (!res.ok) {
      const refusal = await failureText(res);
      throwIfProviderLimit('elevenlabs', { status: res.status, text: refusal });
      throw new ElevenLabsError(`ElevenLabs refused speech: ${refusal}`);
    }
    if (res.body === null) throw new ElevenLabsError('ElevenLabs returned no audio stream');

    this.usage(model, text.length);
    this.opts.logger.info({ model, characters: text.length }, 'elevenlabs: synthesis started');

    return synthesisFromBytes(
      bodyBytes(res.body),
      abort,
      'ElevenLabs',
      (m) => new ElevenLabsError(m),
    );
  }
}

export function createElevenLabs(opts: CreateElevenLabsOptions): ElevenLabsBackend {
  return new ElevenLabsBackend(opts);
}
