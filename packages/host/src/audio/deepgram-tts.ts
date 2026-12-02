// Deepgram Aura-2 text to speech, a speech-out engine behind the shared
// TtsBackend interface (tts.ts), with the account's Deepgram key.
//
// A reply (`openReply`) is ONE WebSocket to Deepgram's streaming speech API for
// the whole reply: each sentence is sent as a `Speak` message the moment it is
// written, Deepgram speaks each as soon as it is complete, and the audio comes
// back as one continuous stream of linear16 at 24 kHz. The end of the reply is
// one `Flush`; the audio is complete when Deepgram answers `Flushed`, and the
// socket is closed. Speaking over the reply closes the socket at once, which
// drops everything still unspoken. One piece of text on its own (`synthesize`:
// an alert, read-aloud) is one HTTP request whose body streams the audio.
//
// The voice IS Deepgram's model id (`aura-2-thalia-en`): the voices are read
// from Deepgram's own model list.
//
// NO FALLBACK: no key, a refusal (bad key, no credits), a warning that drops
// text, or a socket that closes before the reply is spoken all throw with
// Deepgram's own words.

import WebSocket from 'ws';
import type { Logger } from 'pino';
import type { TtsVoice } from '@patch/wire';
import { readKey, type KeySource } from './keySource.js';
import { providerLimitFrom, ProviderLimitError, throwIfProviderLimit } from './providerLimits.js';
import {
  bodyBytes,
  synthesisFromBytes,
  type SynthOptions,
  type TtsBackend,
  type TtsChunk,
  type TtsReply,
  type TtsSynthesis,
} from './tts.js';
import { ttsCharacterUsd, type SpeechUsage } from './voiceCost.js';

export const DEEPGRAM_API = 'https://api.deepgram.com';
export const DEEPGRAM_SPEAK_WS = 'wss://api.deepgram.com/v1/speak';
/** The voice Deepgram's own Aura-2 documentation speaks in: listed first, so it is the default until one is chosen. */
export const DEEPGRAM_DEFAULT_VOICE = 'aura-2-thalia-en';
/** Linear16 mono at 24 kHz, raw: every engine's output. */
const AUDIO_PARAMS = 'encoding=linear16&sample_rate=24000';

export class DeepgramTtsError extends Error {
  override readonly name = 'DeepgramTtsError';
}

export interface CreateDeepgramTtsOptions {
  apiKey: KeySource;
  logger: Logger;
  /** Called once per synthesis or reply, when its text is all sent, with what it billed. */
  onUsage?: (usage: SpeechUsage) => void;
  /** Test seams. */
  fetchImpl?: typeof fetch;
  apiUrl?: string;
  wsUrl?: string;
  now?: () => number;
}

/** Deepgram's own explanation of a refusal, or the bare status. */
function refusalText(status: number, body: string): string {
  let detail = body.slice(0, 300);
  try {
    const j = JSON.parse(body) as { err_msg?: string; reason?: string; message?: string };
    detail = j.err_msg ?? j.reason ?? j.message ?? detail;
  } catch {
    // Not JSON: the raw text above stands.
  }
  return `HTTP ${status}${detail ? `: ${detail}` : ''}`;
}

/** The Aura-2 model of Deepgram's model list, as one voice. */
interface DeepgramModel {
  /** The voice's short name (`thalia`). */
  name?: string;
  canonical_name?: string;
  architecture?: string;
  languages?: string[];
  metadata?: { display_name?: string; accent?: string };
}

function voiceOf(m: DeepgramModel): TtsVoice | null {
  if (m.architecture !== DEEPGRAM_SPEECH_MODEL || typeof m.canonical_name !== 'string') return null;
  const short = m.name ? `${m.name.charAt(0).toUpperCase()}${m.name.slice(1)}` : undefined;
  const name = m.metadata?.display_name ?? short ?? m.canonical_name;
  const accent = m.metadata?.accent;
  return {
    id: m.canonical_name,
    name: accent ? `${name} (${accent})` : name,
    ...(m.languages?.[0] !== undefined ? { category: m.languages[0] } : {}),
  };
}

/**
 * The voices of Deepgram's model list (`GET /v1/models`): its Aura-2 speech
 * models, Deepgram's documented default first, then English, then the rest.
 * Throws when the body is not a model list.
 */
export function deepgramVoices(body: unknown): TtsVoice[] {
  const tts = (body as { tts?: DeepgramModel[] } | null)?.tts;
  if (!Array.isArray(tts)) throw new DeepgramTtsError('Deepgram model list had no speech models');
  const voices = tts.map(voiceOf).filter((v): v is TtsVoice => v !== null);
  const rank = (v: TtsVoice): number =>
    v.id === DEEPGRAM_DEFAULT_VOICE ? 0 : v.category === 'en' ? 1 : 2;
  return voices.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
}

/** The speech model Deepgram's Aura-2 voices belong to: its own architecture name. */
export const DEEPGRAM_SPEECH_MODEL = 'aura-2';

/** PCM16 little-endian bytes as samples; an odd trailing byte is carried to the next frame. */
function samplesOf(bytes: Buffer, carry: { byte?: number }): Int16Array | null {
  let part = bytes;
  if (carry.byte !== undefined) {
    part = Buffer.concat([Buffer.from([carry.byte]), part]);
    delete carry.byte;
  }
  if (part.length % 2 === 1) {
    carry.byte = part[part.length - 1];
    part = part.subarray(0, part.length - 1);
  }
  if (part.length === 0) return null;
  const pcm = new Int16Array(part.length / 2);
  for (let i = 0; i < pcm.length; i++) pcm[i] = part.readInt16LE(i * 2);
  return pcm;
}

export class DeepgramTtsBackend implements TtsBackend {
  readonly id = 'deepgram' as const;
  private readonly fetchImpl: typeof fetch;
  private readonly apiUrl: string;
  private readonly wsUrl: string;
  private readonly now: () => number;

  constructor(private readonly opts: CreateDeepgramTtsOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.apiUrl = opts.apiUrl ?? DEEPGRAM_API;
    this.wsUrl = opts.wsUrl ?? DEEPGRAM_SPEAK_WS;
    this.now = opts.now ?? Date.now;
  }

  isReady(): boolean {
    return readKey(this.opts.apiKey) !== undefined;
  }

  async close(): Promise<void> {}

  private key(): string {
    const key = readKey(this.opts.apiKey);
    if (key === undefined) {
      throw new DeepgramTtsError(
        'Deepgram is selected for speech but the account has no Deepgram key. Set it in Settings → Connected services.',
      );
    }
    return key;
  }

  private static voice(voice: string | undefined): string {
    if (voice === undefined || voice === '') {
      throw new DeepgramTtsError(
        'Deepgram is selected for speech but no voice is chosen. Pick one in Settings → Voice.',
      );
    }
    return voice;
  }

  private usage(model: string, characters: number): void {
    if (characters === 0) return;
    this.opts.onUsage?.({
      kind: 'tts',
      provider: 'deepgram',
      model,
      characters,
      at: this.now(),
      usd: ttsCharacterUsd('deepgram', characters),
    });
  }

  /** Deepgram's Aura-2 voices, from its model list; its documented default first, then English. */
  async listVoices(): Promise<TtsVoice[]> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.apiUrl}/v1/models`, {
        headers: { authorization: `Token ${this.key()}` },
      });
    } catch (err) {
      if (err instanceof DeepgramTtsError) throw err;
      throw new DeepgramTtsError(`Deepgram model list failed: ${(err as Error).message}`);
    }
    if (!res.ok) {
      throw new DeepgramTtsError(
        `Deepgram model list refused: ${refusalText(res.status, await res.text().catch(() => ''))}`,
      );
    }
    return deepgramVoices(await res.json());
  }

  async synthesize(text: string, voice?: string, _opts?: SynthOptions): Promise<TtsSynthesis> {
    const key = this.key();
    const model = DeepgramTtsBackend.voice(voice);
    const abort = new AbortController();
    let res: Response;
    try {
      res = await this.fetchImpl(
        `${this.apiUrl}/v1/speak?model=${encodeURIComponent(model)}&${AUDIO_PARAMS}&container=none`,
        {
          method: 'POST',
          headers: { authorization: `Token ${key}`, 'content-type': 'application/json' },
          body: JSON.stringify({ text }),
          signal: abort.signal,
        },
      );
    } catch (err) {
      throw new DeepgramTtsError(`Deepgram request failed: ${(err as Error).message}`);
    }
    if (!res.ok) {
      const why = refusalText(res.status, await res.text().catch(() => ''));
      throwIfProviderLimit('deepgram', { status: res.status, text: why });
      throw new DeepgramTtsError(`Deepgram refused speech: ${why}`);
    }
    if (res.body === null) throw new DeepgramTtsError('Deepgram returned no audio stream');
    this.usage(model, text.length);
    return synthesisFromBytes(
      bodyBytes(res.body),
      abort,
      'Deepgram',
      (m) => new DeepgramTtsError(m),
    );
  }

  /** One socket for the whole reply: sentences in as they are written, audio out as one stream. */
  openReply(voice?: string, _opts?: SynthOptions): TtsReply {
    const key = this.key();
    const model = DeepgramTtsBackend.voice(voice);
    const logger = this.opts.logger;
    const openedAt = this.now();
    const ws = new WebSocket(`${this.wsUrl}?model=${encodeURIComponent(model)}&${AUDIO_PARAMS}`, {
      headers: { authorization: `Token ${key}` },
    });

    const outbox: string[] = [];
    const chunks: TtsChunk[] = [];
    const carry: { byte?: number } = {};
    let characters = 0;
    let ended = false;
    let cancelled = false;
    let finished = false;
    let failure: Error | undefined;
    let first = true;
    let billed = false;
    /** What was sent is billed once, whether it was heard, cut off or failed. */
    const bill = (): void => {
      if (billed) return;
      billed = true;
      this.usage(model, characters);
    };
    let wake: (() => void) | null = null;
    const poke = (): void => {
      const w = wake;
      wake = null;
      w?.();
    };
    const send = (msg: object): void => {
      const line = JSON.stringify(msg);
      if (ws.readyState === WebSocket.OPEN) ws.send(line);
      else outbox.push(line);
    };
    const fail = (err: Error): void => {
      if (finished || cancelled || failure !== undefined) return;
      failure = err;
      bill();
      ws.terminate();
      poke();
    };
    const finish = (): void => {
      if (finished) return;
      finished = true;
      bill();
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'Close' }));
      poke();
    };

    ws.on('open', () => {
      logger.info({ model, ms: this.now() - openedAt }, 'deepgram tts: reply socket open');
      for (const line of outbox.splice(0)) ws.send(line);
    });
    ws.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (d: Buffer) => (body += d.toString()));
      res.on('end', () => {
        const status = res.statusCode ?? 0;
        const why = refusalText(status, body);
        const limit = providerLimitFrom('deepgram', { status, text: why });
        fail(
          limit !== null
            ? new ProviderLimitError(limit)
            : new DeepgramTtsError(`Deepgram refused speech: ${why}`),
        );
      });
    });
    ws.on('message', (data: Buffer, isBinary: boolean) => {
      if (isBinary) {
        const pcm = samplesOf(data, carry);
        if (pcm === null) return;
        chunks.push({ pcm, first });
        first = false;
        poke();
        return;
      }
      let msg: { type?: string; description?: string; code?: string; err_msg?: string };
      try {
        msg = JSON.parse(data.toString()) as typeof msg;
      } catch {
        fail(new DeepgramTtsError(`Deepgram sent a message that is not JSON: ${data.toString()}`));
        return;
      }
      if (msg.type === 'Flushed') finish();
      else if (msg.type === 'Warning' || msg.type === 'Error') {
        // A warning means text was not spoken (a flush over the limit, text too long).
        fail(
          new DeepgramTtsError(
            `Deepgram: ${msg.description ?? msg.err_msg ?? msg.code ?? JSON.stringify(msg)}`,
          ),
        );
      }
    });
    ws.on('error', (err: Error) => {
      fail(new DeepgramTtsError(`Deepgram stream failed: ${err.message}`));
    });
    ws.on('close', (code: number, reason: Buffer) => {
      if (finished || cancelled) return;
      // A socket that closes with nothing to say was asked for nothing.
      if (ended && characters === 0) {
        finished = true;
        poke();
        return;
      }
      fail(
        new DeepgramTtsError(
          `Deepgram closed the stream before the reply was spoken (${code}${reason.length > 0 ? ` ${reason.toString()}` : ''})`,
        ),
      );
    });

    async function* audio(): AsyncIterableIterator<TtsChunk> {
      for (;;) {
        const chunk = chunks.shift();
        if (chunk !== undefined) {
          yield chunk;
          continue;
        }
        if (cancelled) return;
        if (failure !== undefined) throw failure;
        if (finished) return;
        await new Promise<void>((r) => (wake = r));
      }
    }

    return {
      say(sentence) {
        if (cancelled || ended || sentence.trim() === '') return;
        characters += sentence.length;
        send({ type: 'Speak', text: sentence });
      },
      end() {
        if (cancelled || ended) return;
        ended = true;
        if (characters === 0) {
          // Nothing was said: there is nothing to flush.
          finished = true;
          ws.terminate();
          poke();
          return;
        }
        send({ type: 'Flush' });
      },
      async cancel() {
        if (cancelled) return;
        cancelled = true;
        chunks.length = 0;
        bill();
        ws.terminate();
        poke();
      },
      audio: audio(),
    };
  }
}

export function createDeepgramTts(opts: CreateDeepgramTtsOptions): DeepgramTtsBackend {
  return new DeepgramTtsBackend(opts);
}
