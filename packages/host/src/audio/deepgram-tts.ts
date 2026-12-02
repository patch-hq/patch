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

import type { Logger } from 'pino';
import type { TtsVoice } from '@patch/wire';
import { readKey, type KeySource } from './keySource.js';
import { throwIfProviderLimit } from './providerLimits.js';
import { socketReply, type SocketEvent } from './socket-reply.js';
import {
  bodyBytes,
  synthesisFromBytes,
  type SynthOptions,
  type TtsBackend,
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
  if (m.architecture !== 'aura-2' || typeof m.canonical_name !== 'string') return null;
  const short = m.name ? `${m.name.charAt(0).toUpperCase()}${m.name.slice(1)}` : undefined;
  const name = m.metadata?.display_name ?? short ?? m.canonical_name;
  const accent = m.metadata?.accent;
  return {
    id: m.canonical_name,
    name: accent ? `${name} (${accent})` : name,
    ...(m.languages?.[0] !== undefined ? { category: m.languages[0] } : {}),
  };
}

/** Audio is binary; `Flushed` is the end of the reply; a warning means text was not spoken (a flush over the limit, text too long). */
function readDeepgram(data: Buffer, isBinary: boolean): SocketEvent {
  if (isBinary) return { kind: 'audio', bytes: data };
  let msg: { type?: string; description?: string; code?: string; err_msg?: string };
  try {
    msg = JSON.parse(data.toString()) as typeof msg;
  } catch {
    return { kind: 'error', message: `sent a message that is not JSON: ${data.toString()}` };
  }
  if (msg.type === 'Flushed') return { kind: 'done' };
  if (msg.type === 'Warning' || msg.type === 'Error') {
    return {
      kind: 'error',
      message: msg.description ?? msg.err_msg ?? msg.code ?? JSON.stringify(msg),
    };
  }
  return { kind: 'ignore' };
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
    const body = (await res.json()) as { tts?: DeepgramModel[] };
    if (!Array.isArray(body.tts)) {
      throw new DeepgramTtsError('Deepgram model list had no speech models');
    }
    const voices = body.tts.map(voiceOf).filter((v): v is TtsVoice => v !== null);
    const rank = (v: TtsVoice): number =>
      v.id === DEEPGRAM_DEFAULT_VOICE ? 0 : v.category === 'en' ? 1 : 2;
    return voices.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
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
    return socketReply({
      label: 'Deepgram',
      provider: 'deepgram',
      url: `${this.wsUrl}?model=${encodeURIComponent(model)}&${AUDIO_PARAMS}`,
      headers: { authorization: `Token ${key}` },
      speak: (sentence) => ({ type: 'Speak', text: sentence }),
      end: { type: 'Flush' },
      close: { type: 'Close' },
      read: readDeepgram,
      refusal: refusalText,
      makeError: (m) => new DeepgramTtsError(m),
      bill: (characters) => this.usage(model, characters),
      logger: this.opts.logger,
      now: this.now,
      logContext: { model },
    });
  }
}

export function createDeepgramTts(opts: CreateDeepgramTtsOptions): DeepgramTtsBackend {
  return new DeepgramTtsBackend(opts);
}
