// Cartesia Sonic text to speech, a speech-out engine behind the shared
// TtsBackend interface (tts.ts), with the account's Cartesia key. A sentence is
// one `POST /tts/bytes` asking for a raw container, `pcm_s16le` at 24 kHz: the
// response body streams back as PCM16 mono and is handed on as it arrives.
//
// The voices are read from Cartesia's own voice list (English, paged).
//
// NO FALLBACK: no key, no voice, a refusal (bad key, no credits) or a stream
// that dies part-way all throw with Cartesia's own words.

import type { Logger } from 'pino';
import type { TtsVoice } from '@patch/wire';
import { rawPcmOnly, refusalText } from './http-tts.js';
import { readKey, type KeySource } from './keySource.js';
import {
  bodyBytes,
  sentenceReply,
  synthesisFromBytes,
  type SynthOptions,
  type TtsBackend,
  type TtsReply,
  type TtsSynthesis,
} from './tts.js';
import { ttsCharacterUsd, type SpeechUsage } from './voiceCost.js';

export const CARTESIA_API = 'https://api.cartesia.ai';
/** The API version every request names; Cartesia accepts only this one. */
export const CARTESIA_VERSION = '2026-08-14';
export const CARTESIA_MODEL = 'sonic-3.6';
/** Voices per page of Cartesia's list (its maximum), and how many pages are read before giving up. */
const PAGE_SIZE = 100;
const MAX_PAGES = 20;

export class CartesiaTtsError extends Error {
  override readonly name = 'CartesiaTtsError';
}

export interface CreateCartesiaTtsOptions {
  apiKey: KeySource;
  logger: Logger;
  onUsage?: (usage: SpeechUsage) => void;
  fetchImpl?: typeof fetch;
  apiUrl?: string;
  now?: () => number;
}

interface CartesiaVoice {
  id: string;
  name: string;
  language?: string;
}

export class CartesiaTtsBackend implements TtsBackend {
  readonly id = 'cartesia' as const;
  private readonly fetchImpl: typeof fetch;
  private readonly apiUrl: string;
  private readonly now: () => number;

  constructor(private readonly opts: CreateCartesiaTtsOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.apiUrl = opts.apiUrl ?? CARTESIA_API;
    this.now = opts.now ?? Date.now;
  }

  private key(): string {
    const key = readKey(this.opts.apiKey);
    if (key === undefined) {
      throw new CartesiaTtsError(
        'Cartesia is selected for speech but the account has no Cartesia key. Set it in Settings → Connected services.',
      );
    }
    return key;
  }

  private headers(key: string): Record<string, string> {
    return { authorization: `Bearer ${key}`, 'cartesia-version': CARTESIA_VERSION };
  }

  /** One request per sentence, the next ones running while the current one plays. */
  openReply(voice?: string, opts?: SynthOptions): TtsReply {
    return sentenceReply((sentence) => this.synthesize(sentence, voice, opts));
  }

  isReady(): boolean {
    return readKey(this.opts.apiKey) !== undefined;
  }

  async close(): Promise<void> {}

  /** Cartesia's English voices, every page of its list. */
  async listVoices(): Promise<TtsVoice[]> {
    const key = this.key();
    const voices: TtsVoice[] = [];
    let after: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const query = new URLSearchParams({ limit: String(PAGE_SIZE), language: 'en' });
      if (after !== undefined) query.set('starting_after', after);
      let res: Response;
      try {
        res = await this.fetchImpl(`${this.apiUrl}/voices?${query.toString()}`, {
          headers: this.headers(key),
        });
      } catch (err) {
        throw new CartesiaTtsError(`Cartesia voice list failed: ${(err as Error).message}`);
      }
      if (!res.ok) {
        throw new CartesiaTtsError(
          `Cartesia voice list refused: ${refusalText(res.status, await res.text().catch(() => ''))}`,
        );
      }
      const body = (await res.json()) as {
        data?: CartesiaVoice[];
        has_more?: boolean;
        next_page?: string | null;
      };
      if (!Array.isArray(body.data))
        throw new CartesiaTtsError('Cartesia voice list had no voices');
      for (const v of body.data) {
        voices.push({
          id: v.id,
          name: v.name,
          ...(v.language !== undefined ? { category: v.language } : {}),
        });
      }
      if (body.has_more !== true) return voices;
      if (typeof body.next_page !== 'string' || body.next_page === '') {
        throw new CartesiaTtsError('Cartesia voice list has more voices but no next page');
      }
      after = body.next_page;
    }
    throw new CartesiaTtsError(
      `Cartesia voice list is longer than ${MAX_PAGES * PAGE_SIZE} voices`,
    );
  }

  async synthesize(text: string, voice?: string, _opts?: SynthOptions): Promise<TtsSynthesis> {
    const key = this.key();
    if (voice === undefined || voice === '') {
      throw new CartesiaTtsError(
        'Cartesia is selected for speech but no voice is chosen. Pick one in Settings → Voice.',
      );
    }
    const abort = new AbortController();
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.apiUrl}/tts/bytes`, {
        method: 'POST',
        headers: { ...this.headers(key), 'content-type': 'application/json' },
        body: JSON.stringify({
          model_id: CARTESIA_MODEL,
          transcript: text,
          voice: { id: voice },
          output_format: { container: 'raw', encoding: 'pcm_s16le', sample_rate: 24000 },
        }),
        signal: abort.signal,
      });
    } catch (err) {
      throw new CartesiaTtsError(`Cartesia request failed: ${(err as Error).message}`);
    }
    if (!res.ok) {
      throw new CartesiaTtsError(
        `Cartesia refused speech: ${refusalText(res.status, await res.text().catch(() => ''))}`,
      );
    }
    if (res.body === null) throw new CartesiaTtsError('Cartesia returned no audio stream');
    this.opts.logger.info(
      { model: CARTESIA_MODEL, characters: text.length },
      'cartesia tts: synthesis started',
    );
    this.opts.onUsage?.({
      kind: 'tts',
      provider: 'cartesia',
      model: CARTESIA_MODEL,
      characters: text.length,
      at: this.now(),
      usd: ttsCharacterUsd('cartesia', text.length),
    });
    return synthesisFromBytes(
      rawPcmOnly(bodyBytes(res.body), 'Cartesia', (m) => new CartesiaTtsError(m)),
      abort,
      'Cartesia',
      (m) => new CartesiaTtsError(m),
    );
  }
}

export function createCartesiaTts(opts: CreateCartesiaTtsOptions): CartesiaTtsBackend {
  return new CartesiaTtsBackend(opts);
}
