// Google Cloud Text-to-Speech, two engines behind the shared TtsBackend
// interface (tts.ts) — Neural2 and Chirp 3 HD, priced differently so each is its
// own engine — with the account's Google Cloud API key (a key whose project has
// the Text-to-Speech API enabled).
//
// A sentence is one `POST /v1/text:synthesize` asking for `LINEAR16` at 24 kHz.
// Google answers with one JSON body holding the audio as base64 WAV, so a
// sentence arrives whole rather than streamed; the WAV header is taken off and
// the PCM16 samples handed on. The key travels in the `X-Goog-Api-Key` header,
// never the URL.
//
// The voices are read from Google's own voice list (English locales), and the
// voice's name carries its language (`en-GB-Neural2-B`).
//
// NO FALLBACK: no key, no voice, a refusal (bad key, API not enabled, quota) or
// audio that is not PCM16 mono at 24 kHz all throw with Google's own words.

import type { Logger } from 'pino';
import type { TtsBackendId, TtsVoice } from '@patch/wire';
import { refusalText, wavToPcm16 } from './http-tts.js';
import { readKey, type KeySource } from './keySource.js';
import {
  sentenceReply,
  synthesisFromBytes,
  type SynthOptions,
  type TtsBackend,
  type TtsReply,
  type TtsSynthesis,
} from './tts.js';
import { ttsCharacterUsd, type SpeechUsage } from './voiceCost.js';

export const GOOGLE_TTS_API = 'https://texttospeech.googleapis.com';
const SAMPLE_RATE = 24_000;

export type GoogleTtsId = Extract<TtsBackendId, `google-${string}`>;

/** The family of voice each engine speaks: the segment of a voice name that says it. */
export const GOOGLE_VOICE_FAMILY: Record<GoogleTtsId, string> = {
  'google-neural2': 'Neural2',
  'google-chirp3': 'Chirp3-HD',
};

export class GoogleTtsError extends Error {
  override readonly name = 'GoogleTtsError';
}

export interface CreateGoogleTtsOptions {
  id: GoogleTtsId;
  apiKey: KeySource;
  logger: Logger;
  onUsage?: (usage: SpeechUsage) => void;
  fetchImpl?: typeof fetch;
  apiUrl?: string;
  now?: () => number;
}

/** The language of a voice name (`en-GB-Neural2-B` → `en-GB`). */
export function languageOfVoice(name: string): string | undefined {
  const m = /^([a-z]{2,3}-[A-Z]{2})-/.exec(name);
  return m?.[1];
}

export class GoogleTtsBackend implements TtsBackend {
  readonly id: GoogleTtsId;
  private readonly fetchImpl: typeof fetch;
  private readonly apiUrl: string;
  private readonly now: () => number;

  constructor(private readonly opts: CreateGoogleTtsOptions) {
    this.id = opts.id;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.apiUrl = opts.apiUrl ?? GOOGLE_TTS_API;
    this.now = opts.now ?? Date.now;
  }

  private key(): string {
    const key = readKey(this.opts.apiKey);
    if (key === undefined) {
      throw new GoogleTtsError(
        'Google Cloud is selected for speech but the account has no Google Cloud Speech key. Set it in Settings → Connected services.',
      );
    }
    return key;
  }

  /** One request per sentence, the next ones running while the current one plays. */
  openReply(voice?: string, opts?: SynthOptions): TtsReply {
    return sentenceReply((sentence) => this.synthesize(sentence, voice, opts));
  }

  isReady(): boolean {
    return readKey(this.opts.apiKey) !== undefined;
  }

  async close(): Promise<void> {}

  /** This engine's English voices, from Google's list. */
  async listVoices(): Promise<TtsVoice[]> {
    const key = this.key();
    const family = GOOGLE_VOICE_FAMILY[this.id];
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.apiUrl}/v1/voices`, {
        headers: { 'x-goog-api-key': key },
      });
    } catch (err) {
      throw new GoogleTtsError(`Google voice list failed: ${(err as Error).message}`);
    }
    if (!res.ok) {
      throw new GoogleTtsError(
        `Google voice list refused: ${refusalText(res.status, await res.text().catch(() => ''))}`,
      );
    }
    const body = (await res.json()) as {
      voices?: { name: string; ssmlGender?: string }[];
    };
    if (!Array.isArray(body.voices)) throw new GoogleTtsError('Google voice list had no voices');
    return body.voices
      .filter((v) => v.name.includes(`-${family}-`) && languageOfVoice(v.name)?.startsWith('en-'))
      .map((v) => ({
        id: v.name,
        name: v.name.slice(v.name.indexOf(`-${family}-`) + family.length + 2),
        category: languageOfVoice(v.name) as string,
      }))
      .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  }

  async synthesize(text: string, voice?: string, _opts?: SynthOptions): Promise<TtsSynthesis> {
    const key = this.key();
    if (voice === undefined || voice === '') {
      throw new GoogleTtsError(
        'Google Cloud is selected for speech but no voice is chosen. Pick one in Settings → Voice.',
      );
    }
    const languageCode = languageOfVoice(voice);
    if (languageCode === undefined) {
      throw new GoogleTtsError(`Google voice "${voice}" does not name a language (e.g. en-GB-…)`);
    }
    const abort = new AbortController();
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.apiUrl}/v1/text:synthesize`, {
        method: 'POST',
        headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
        body: JSON.stringify({
          input: { text },
          voice: { languageCode, name: voice },
          audioConfig: { audioEncoding: 'LINEAR16', sampleRateHertz: SAMPLE_RATE },
        }),
        signal: abort.signal,
      });
    } catch (err) {
      throw new GoogleTtsError(`Google request failed: ${(err as Error).message}`);
    }
    if (!res.ok) {
      throw new GoogleTtsError(
        `Google refused speech: ${refusalText(res.status, await res.text().catch(() => ''))}`,
      );
    }
    const fail = (m: string): Error => new GoogleTtsError(m);
    let pcm: Uint8Array;
    try {
      const body = (await res.json()) as { audioContent?: string };
      if (typeof body.audioContent !== 'string' || body.audioContent === '') {
        throw new GoogleTtsError('Google returned no audio');
      }
      pcm = wavToPcm16(Buffer.from(body.audioContent, 'base64'), SAMPLE_RATE, 'Google', fail);
    } catch (err) {
      if (err instanceof GoogleTtsError) throw err;
      throw new GoogleTtsError(`Google response unreadable: ${(err as Error).message}`);
    }
    this.opts.logger.info(
      { voice, characters: text.length },
      `google tts: synthesis (${this.id}) done`,
    );
    this.opts.onUsage?.({
      kind: 'tts',
      provider: this.id,
      model: voice,
      characters: text.length,
      at: this.now(),
      usd: ttsCharacterUsd(this.id, text.length),
    });
    async function* once(): AsyncIterableIterator<Uint8Array> {
      yield pcm;
    }
    return synthesisFromBytes(once(), abort, 'Google', fail);
  }
}

export function createGoogleTts(opts: CreateGoogleTtsOptions): GoogleTtsBackend {
  return new GoogleTtsBackend(opts);
}
