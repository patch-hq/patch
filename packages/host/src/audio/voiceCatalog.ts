// What each voice provider offers, read from its own API with this host's key
// (spec/07 § The voice agent, § Direct calls): the voice agent's models and
// voices, the Local agent's text models, and the text to speech and speech to text models a direct call's
// cloud engines offer. Never a list built in — except where the provider's API
// has no list (Gemini Live's and OpenAI's voices, ElevenLabs' Scribe models),
// which are the ones its documentation names.
//
// The host reports the reads on `host.host.voiceCatalog`; Settings → Refresh
// sends `host.voice_catalog_refresh`. A failed read is reported with its
// reason, never as an empty list.

import { readKey, type KeySource } from './keySource.js';
import WebSocket from 'ws';
import { anthropicKeyHeaders } from '@patch/wire';
import { chatModel } from './cascade-model.js';
import { ProviderRefusal, providerFetch, refusalFrom, wordsOf } from './providerRefusal.js';
import {
  CATALOG_PROVIDER_LABEL,
  CatalogProvider,
  GEMINI_VOICES,
  LOCAL_MODELS,
  LocalModelProvider,
  SUBSCRIPTION_PROVIDER,
  OPENAI_TTS_VOICES,
  OPENAI_VOICES,
  VOICE_AGENT_ENGINES,
  hostedAgent,
  localAgent,
  localModelLabel,
  type KeyedLocalProvider,
  type LocalSetup,
  type CatalogItem,
  type UnavailableItem,
  type VoiceAgentSetting,
  type VoiceCatalog,
  type VoiceCatalogEntry,
  voiceModelPrice,
} from '@patch/wire/audio';
import type { ModelPrice } from '@patch/wire';

export type CatalogFetch = (url: string, init: RequestInit) => Promise<Response>;

export type CatalogEndpoints = Record<CatalogProvider, string>;

export const CATALOG_ENDPOINTS: CatalogEndpoints = {
  gemini: 'https://generativelanguage.googleapis.com',
  openai: 'https://api.openai.com',
  elevenlabs: 'https://api.elevenlabs.io',
  groq: 'https://api.groq.com',
  anthropic: 'https://api.anthropic.com',
  deepinfra: 'https://api.deepinfra.com',
};

async function getJson(
  fetchImpl: CatalogFetch,
  url: string,
  headers: Record<string, string>,
  provider: string,
): Promise<unknown> {
  return (await providerFetch(provider, fetchImpl, url, { headers })).json();
}

const byLabel = (a: CatalogItem, b: CatalogItem): number => a.label.localeCompare(b.label);

/**
 * Whether a model can run a call: a Live or Realtime model that talks. The
 * providers' lists also hold models that only translate, only transcribe,
 * drive robots or Genie worlds, are Whisper-only, or are deprecated; none of
 * those can hold a conversation, so none is offered. Nor is a call model with
 * no entry in wire's price table (`VOICE_MODEL_PRICES`): a call is always priced.
 */
const NOT_A_CALL_MODEL = /translat|transcri|robot|genie|whisper|deprecat/i;
export function canRunACall(...described: (string | undefined)[]): boolean {
  return !described.some((d) => d !== undefined && NOT_A_CALL_MODEL.test(d));
}
const isPricedCallModel = (id: string, ...described: (string | undefined)[]): boolean =>
  canRunACall(id, ...described) && voiceModelPrice(id) !== undefined;

/**
 * Models that cannot hold a text conversation: embeddings, speech in or out,
 * image and video generation, moderation and safety classifiers, realtime and
 * audio-only models, completion-only ones, music generators, agent previews, search-only
 * variants and the Responses-API-only codex and pro models. Price plays no part: a model
 * with no price in wire's `LOCAL_MODELS` is still offered (its calls cost "unknown").
 */
const NOT_A_CHAT_MODEL =
  /embed|tts|text-to-speech|speech|whisper|transcri|realtime|audio|live|image|imagen|dall-e|veo|sora|moderation|guard|safeguard|aqa|orpheus|instruct|davinci|babbage|robotics|genie|translat|deep-research|computer-use|lyria|banana|antigravity|search|codex/i;

/** OpenAI's pro models answer on the Responses API only, which the Local agent does not speak. */
const OPENAI_RESPONSES_ONLY = /-pro(?:-\d|$)/;

/**
 * The Local voice agent's models a provider's list holds: every one that can
 * hold a text conversation, named by `LOCAL_MODELS` where it has an entry,
 * else by the provider's own name for it, sorted by that name.
 */
export function localChatModels(
  provider: KeyedLocalProvider,
  listed: Iterable<{ id: string; label?: string | undefined }>,
): CatalogItem[] {
  const out: CatalogItem[] = [];
  const seen = new Set<string>();
  for (const m of listed) {
    if (NOT_A_CHAT_MODEL.test(m.id) || seen.has(m.id)) continue;
    if (provider === 'openai' && OPENAI_RESPONSES_ONLY.test(m.id)) continue;
    seen.add(m.id);
    out.push({ id: m.id, label: localModelLabel(provider, m.id, m.label) });
  }
  return out.sort(byLabel);
}

/** Gemini models that speak the Live API (`bidiGenerateContent`) and those that generate text (the Local agent's), every page. */
async function geminiModels(
  fetchImpl: CatalogFetch,
  key: string,
  base: string,
): Promise<{ models: CatalogItem[]; localModels: CatalogItem[] }> {
  const out: CatalogItem[] = [];
  const text: { id: string; label: string | undefined }[] = [];
  let pageToken: string | undefined;
  do {
    const url = `${base}/v1beta/models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const body = (await getJson(fetchImpl, url, { 'x-goog-api-key': key }, 'Gemini')) as {
      models?: {
        name?: string;
        displayName?: string;
        description?: string;
        supportedGenerationMethods?: string[];
      }[];
      nextPageToken?: string;
    };
    if (!Array.isArray(body.models)) throw new Error('Gemini model list failed: no models');
    for (const m of body.models) {
      if (m.name && m.supportedGenerationMethods?.includes('generateContent')) {
        text.push({ id: m.name.replace(/^models\//, ''), label: m.displayName });
      }
      if (!m.name || !m.supportedGenerationMethods?.includes('bidiGenerateContent')) continue;
      if (!isPricedCallModel(m.name, m.displayName, m.description)) continue;
      out.push({ id: m.name, label: m.displayName || m.name.replace(/^models\//, '') });
    }
    pageToken = body.nextPageToken || undefined;
  } while (pageToken);
  return { models: out.sort(byLabel), localModels: localChatModels('gemini', text) };
}

/** OpenAI's Realtime models (the voice agent), and its text to speech and transcription models (direct calls). */
async function openaiModels(
  fetchImpl: CatalogFetch,
  key: string,
  base: string,
): Promise<
  Pick<VoiceCatalogEntry, 'transcriptionModels'> & {
    models: CatalogItem[];
    speechModels: CatalogItem[];
    localModels: CatalogItem[];
  }
> {
  const body = (await getJson(
    fetchImpl,
    `${base}/v1/models`,
    { authorization: `Bearer ${key}` },
    'OpenAI',
  )) as { data?: { id?: string }[] };
  if (!Array.isArray(body.data)) throw new Error('OpenAI model list failed: no data');
  const ids = body.data.flatMap((m) => (m.id ? [m.id] : []));
  const items = (keep: (id: string) => boolean): CatalogItem[] =>
    ids
      .filter(keep)
      .map((id) => ({ id, label: id }))
      .sort(byLabel);
  return {
    models: items((id) => /realtime/.test(id) && isPricedCallModel(id)),
    speechModels: items((id) => /tts/.test(id) && !/realtime/.test(id)),
    // Speech to text: the gpt-4o transcribe models and whisper-1, as OpenAI lists them.
    transcriptionModels: items(
      (id) => /transcribe|^whisper-/.test(id) && !/realtime|diariz/.test(id),
    ),
    localModels: localChatModels(
      'openai',
      ids.map((id) => ({ id })),
    ),
  };
}

/** Groq's speech to text models (the Whisper models its API lists) and the Local agent's text models. */
async function groqModels(
  fetchImpl: CatalogFetch,
  key: string,
  base: string,
): Promise<Pick<VoiceCatalogEntry, 'transcriptionModels' | 'localModels'>> {
  const body = (await getJson(
    fetchImpl,
    `${base}/openai/v1/models`,
    { authorization: `Bearer ${key}` },
    'Groq',
  )) as { data?: { id?: string; active?: boolean }[] };
  if (!Array.isArray(body.data)) throw new Error('Groq model list failed: no data');
  const active = body.data.flatMap((m) => (m.id && m.active !== false ? [m.id] : []));
  return {
    transcriptionModels: active
      .filter((id) => /whisper/.test(id))
      .map((id) => ({ id, label: id }))
      .sort(byLabel),
    localModels: localChatModels(
      'groq',
      active.map((id) => ({ id })),
    ),
  };
}

/** Anthropic's models, every page: all of them hold a text conversation. */
async function anthropicLocalModels(
  fetchImpl: CatalogFetch,
  key: string,
  base: string,
  workspaceId: string | undefined,
): Promise<CatalogItem[]> {
  const ids: { id: string; label: string | undefined }[] = [];
  let after: string | undefined;
  do {
    const body = (await getJson(
      fetchImpl,
      `${base}/v1/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ''}`,
      anthropicKeyHeaders(key, workspaceId),
      'Anthropic',
    )) as {
      data?: { id?: string; display_name?: string }[];
      has_more?: boolean;
      last_id?: string | null;
    };
    if (!Array.isArray(body.data)) throw new Error('Anthropic model list failed: no data');
    for (const m of body.data) if (m.id) ids.push({ id: m.id, label: m.display_name });
    after = body.has_more && body.last_id ? body.last_id : undefined;
  } while (after);
  return localChatModels('anthropic', ids);
}

/**
 * Whether ElevenLabs' live speech stream (`stream-input`, what every call speaks through)
 * accepts a model: null when it opens, the provider's reason when it refuses the model.
 * Opened and closed with nothing sent, so nothing is spoken or billed. Throws when the
 * check itself could not be made (no answer, the network), so a read never shrinks quietly.
 */
export type SpeechStreamProbe = (
  key: string,
  model: string,
  voice: string,
) => Promise<string | null>;

const STREAM_PROBE_TIMEOUT_MS = 10_000;

export function elevenLabsStreamProbe(base: string): SpeechStreamProbe {
  const wsBase = base.replace(/^http/, 'ws');
  return (key, model, voice) =>
    new Promise((resolve, reject) => {
      const query = new URLSearchParams({ model_id: model, output_format: 'pcm_24000' });
      const ws = new WebSocket(
        `${wsBase}/v1/text-to-speech/${encodeURIComponent(voice)}/stream-input?${query}`,
        { headers: { 'xi-api-key': key } },
      );
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error(`ElevenLabs speech stream check for ${model} had no answer`));
      }, STREAM_PROBE_TIMEOUT_MS);
      ws.on('open', () => {
        clearTimeout(timer);
        ws.close();
        resolve(null);
      });
      ws.on('unexpected-response', (_req, res) => {
        let body = '';
        res.on('data', (d: Buffer) => (body += d.toString()));
        res.on('end', () => {
          clearTimeout(timer);
          ws.terminate();
          const status = res.statusCode ?? 0;
          if (status >= 400 && status < 500 && status !== 401 && status !== 429) {
            resolve(wordsOf(body) || `HTTP ${status}`);
          } else {
            reject(refusalFrom('ElevenLabs', status, body));
          }
        });
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(new Error(`ElevenLabs speech stream check for ${model} failed: ${err.message}`));
      });
    });
}

/** The provider's own words for a refused model, from its JSON error body. */
/** ElevenLabs Agents' LLMs, its voices (every page) and its speech models. */
async function elevenLabsCatalog(
  fetchImpl: CatalogFetch,
  key: string,
  base: string,
  probe: SpeechStreamProbe,
): Promise<
  Pick<
    VoiceCatalogEntry,
    'models' | 'voices' | 'speechModels' | 'unavailableSpeechModels' | 'transcriptionModels'
  >
> {
  const headers = { 'xi-api-key': key };
  const llms = (await getJson(
    fetchImpl,
    `${base}/v1/convai/llm/list`,
    headers,
    'ElevenLabs LLM list failed',
  )) as { llms?: { llm?: string; deprecation_info?: unknown }[] };
  if (!Array.isArray(llms.llms)) throw new Error('ElevenLabs LLM list failed: no llms');
  const models = llms.llms
    .flatMap((l) => (l.llm && !l.deprecation_info ? [{ id: l.llm, label: l.llm }] : []))
    .sort(byLabel);

  const voices: CatalogItem[] = [];
  let pageToken: string | undefined;
  do {
    const body = (await getJson(
      fetchImpl,
      `${base}/v2/voices?page_size=100${pageToken ? `&next_page_token=${encodeURIComponent(pageToken)}` : ''}`,
      headers,
      'ElevenLabs',
    )) as {
      voices?: { voice_id?: string; name?: string; category?: string }[];
      has_more?: boolean;
      next_page_token?: string | null;
    };
    if (!Array.isArray(body.voices)) throw new Error('ElevenLabs voice list failed: no voices');
    for (const v of body.voices) {
      if (!v.voice_id) continue;
      const name = v.name || v.voice_id;
      voices.push({
        id: v.voice_id,
        label:
          v.category && v.category !== 'premade'
            ? `${name} (${v.category === 'generated' ? 'designed' : v.category})`
            : name,
      });
    }
    pageToken = body.has_more && body.next_page_token ? body.next_page_token : undefined;
  } while (pageToken);

  const tts = (await getJson(fetchImpl, `${base}/v1/models`, headers, 'ElevenLabs')) as {
    model_id?: string;
    name?: string;
    can_do_text_to_speech?: boolean;
  }[];
  if (!Array.isArray(tts)) throw new Error('ElevenLabs speech model list failed: not a list');
  const listed = tts.flatMap((m) =>
    m.model_id && m.can_do_text_to_speech ? [{ id: m.model_id, label: m.name || m.model_id }] : [],
  );
  // Listed is not usable: the live stream a call speaks through refuses some of them
  // (the v3 and v4 families), so each is tried there and only those it accepts are offered.
  const sorted = voices.sort(byLabel);
  const voice = sorted[0]?.id;
  if (voice === undefined)
    throw new Error('ElevenLabs voice list failed: the account has no voices');
  const reasons = await Promise.all(listed.map((m) => probe(key, m.id, voice)));
  const speechModels = listed.filter((_, i) => reasons[i] === null);
  const unavailableSpeechModels = listed.flatMap((m, i) =>
    reasons[i] === null ? [] : [{ ...m, reason: reasons[i]! }],
  );
  // ElevenLabs' API lists no speech to text models; Scribe's is the one its
  // speech to text reference names.
  return {
    models,
    voices: sorted,
    speechModels,
    unavailableSpeechModels,
    transcriptionModels: documented(['scribe_v2']),
  };
}

/** One model of DeepInfra's list: only what a catalog reads of it. */
interface DeepInfraListed {
  model_name?: string;
  type?: string;
  /** Epoch seconds from which DeepInfra no longer serves the model. */
  deprecated?: number | null;
  private?: number;
  pricing?: {
    type?: string;
    cents_per_input_chars?: number;
    cents_per_input_sec?: number;
    cents_per_sec?: number;
  };
}

/** A listed model's price in dollars, or undefined when DeepInfra prices it in a way this does not read. */
function deepinfraPrice(pricing: DeepInfraListed['pricing']): ModelPrice | undefined {
  if (pricing?.type === 'input_character_length' && pricing.cents_per_input_chars !== undefined) {
    return { per: 'character', usd: pricing.cents_per_input_chars / 100 };
  }
  if (pricing?.type === 'input_length' && pricing.cents_per_input_sec !== undefined) {
    return { per: 'second', usd: pricing.cents_per_input_sec / 100 };
  }
  if (pricing?.type === 'time' && pricing.cents_per_sec !== undefined) {
    return { per: 'second', usd: pricing.cents_per_sec / 100 };
  }
  return undefined;
}

/**
 * Every text to speech and speech to text model DeepInfra lists and still
 * serves, with its price. Nothing here is chosen for the account: all of them
 * are offered, and one that cannot speak a request says so when it is used.
 */
async function deepinfraCatalog(
  fetchImpl: CatalogFetch,
  key: string,
  base: string,
  now: number,
): Promise<Omit<VoiceCatalogEntry, 'at' | 'error'>> {
  const listed = await getJson(
    fetchImpl,
    `${base}/models/list`,
    { authorization: `Bearer ${key}` },
    'DeepInfra',
  );
  if (!Array.isArray(listed)) throw new Error('DeepInfra model list failed: not a list');
  const served = (listed as DeepInfraListed[]).filter(
    (m) =>
      typeof m.model_name === 'string' &&
      m.private !== 1 &&
      (m.deprecated === null || m.deprecated === undefined || m.deprecated * 1000 > now),
  );
  const ofType = (type: string): CatalogItem[] =>
    served
      .filter((m) => m.type === type)
      .map((m) => ({ id: m.model_name!, label: m.model_name! }))
      .sort(byLabel);
  const modelPrices: Record<string, ModelPrice> = {};
  for (const m of served) {
    const price = deepinfraPrice(m.pricing);
    if (price !== undefined) modelPrices[m.model_name!] = price;
  }
  return {
    speechModels: ofType('text-to-speech'),
    transcriptionModels: ofType('automatic-speech-recognition'),
    modelPrices,
  };
}

const documented = (names: readonly string[]): CatalogItem[] =>
  names.map((n) => ({ id: n, label: n }));

/**
 * Why a refusal means the model can never run a call on this account, or null
 * when it says nothing about the model: a busy minute, an outage, a timeout, or
 * the account out of credits (which every model of the provider shares, and the
 * call itself says). Permanent: the provider does not know the model, has closed
 * it to this account, rejects the request a call makes of it, or gives this
 * account's plan none of it (`limit: 0`).
 */
export function permanentRefusal(err: unknown): string | null {
  if (!(err instanceof ProviderRefusal) || err.status === undefined) return null;
  const said = err.said || `HTTP ${err.status}`;
  if (err.status === 400 || err.status === 403 || err.status === 404) return said;
  if (err.status === 429 && /\blimit: 0\b/.test(said)) {
    return `This account's plan includes none of it. ${said.split('\n')[0]}`;
  }
  return null;
}

/** How long a test request may take before it is counted as a busy model, not a refusal. */
export const PROBE_TIMEOUT_MS = 20_000;
/** Test requests in flight at once per provider. */
const PROBE_CONCURRENCY = 4;

const THOUGHT_TAG = /^\s*<thought>/;

/** One short turn, asked exactly as a call asks it; the reason it cannot run a call, or null. */
export type LocalModelProbe = (provider: KeyedLocalProvider, id: string) => Promise<string | null>;

/** The probe a host runs: the call's own text model (`chatModel`), stopped at its first word. */
export function callModelProbe(
  key: string,
  fetchImpl: CatalogFetch,
  endpoint?: string,
  anthropicWorkspaceId?: string,
): LocalModelProbe {
  return async (provider, id) => {
    const signal = AbortSignal.timeout(PROBE_TIMEOUT_MS);
    const model = chatModel({
      provider,
      model: id,
      reasoningEffort: LOCAL_MODELS.find((m) => m.provider === provider && m.id === id)
        ?.reasoningEffort,
      apiKey: key,
      ...(provider === 'anthropic' && anthropicWorkspaceId
        ? { workspaceId: anthropicWorkspaceId }
        : {}),
      fetchImpl: (endpoint === undefined
        ? fetchImpl
        : (url: string, init: RequestInit) =>
            fetchImpl(`${endpoint}${new URL(url).pathname}`, init)) as typeof fetch,
    });
    // The opening words, gathered until they can be told apart from a reasoning tag (a stream may split it).
    let opening = '';
    const judged = (): string | null =>
      THOUGHT_TAG.test(opening)
        ? 'It answers with its reasoning as text, which a call would read aloud.'
        : null;
    try {
      for await (const ev of model.stream({
        messages: [{ role: 'user', content: 'Say OK.' }],
        tools: [],
        signal,
      })) {
        if (ev.type === 'tool_calls') return null;
        if (ev.type !== 'text') continue;
        opening += ev.delta;
        if (opening.trimStart().length >= '<thought>'.length) return judged();
      }
      return judged();
    } catch (err) {
      return permanentRefusal(err);
    }
  };
}

/** Splits a provider's listed chat models into those a call can use and those it refused for good. */
async function probeLocalModels(
  provider: KeyedLocalProvider,
  listed: CatalogItem[],
  probe: LocalModelProbe,
): Promise<{ localModels: CatalogItem[]; unavailableLocalModels: UnavailableItem[] }> {
  const reasons: (string | null)[] = new Array<string | null>(listed.length).fill(null);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < listed.length) {
      const i = next++;
      reasons[i] = await probe(provider, listed[i]!.id);
    }
  };
  await Promise.all(Array.from({ length: PROBE_CONCURRENCY }, worker));
  return {
    localModels: listed.filter((_, i) => reasons[i] === null),
    unavailableLocalModels: listed.flatMap((m, i) =>
      reasons[i] === null ? [] : [{ ...m, reason: reasons[i]! }],
    ),
  };
}

/** One read of a provider, its Local chat models each tried once. Throws with the provider's own reason. */
export async function readVoiceCatalog(
  provider: CatalogProvider,
  key: string,
  opts: {
    fetchImpl?: CatalogFetch;
    endpoints?: Partial<CatalogEndpoints>;
    /** The workspace an organisation-level Anthropic key works in. */
    anthropicWorkspaceId?: string;
    /** How ElevenLabs' speech models are tried on its live stream; the real socket by default. */
    speechStreamProbe?: SpeechStreamProbe;
    now?: () => number;
  } = {},
): Promise<Omit<VoiceCatalogEntry, 'at' | 'error'>> {
  const fetchImpl = opts.fetchImpl ?? (fetch as CatalogFetch);
  const base = { ...CATALOG_ENDPOINTS, ...opts.endpoints }[provider];
  const tried = async <T extends { localModels?: CatalogItem[] }>(
    p: KeyedLocalProvider,
    read: T,
  ): Promise<T> => ({
    ...read,
    ...(await probeLocalModels(
      p,
      read.localModels ?? [],
      callModelProbe(key, fetchImpl, opts.endpoints?.[p], opts.anthropicWorkspaceId),
    )),
  });
  if (provider === 'gemini') {
    return tried('gemini', {
      ...(await geminiModels(fetchImpl, key, base)),
      voices: documented(GEMINI_VOICES),
    });
  }
  if (provider === 'openai') {
    return tried('openai', {
      ...(await openaiModels(fetchImpl, key, base)),
      voices: documented(OPENAI_VOICES),
      speechVoices: documented(OPENAI_TTS_VOICES),
    });
  }
  if (provider === 'groq') {
    return tried('groq', await groqModels(fetchImpl, key, base));
  }
  if (provider === 'deepinfra') {
    return deepinfraCatalog(fetchImpl, key, base, (opts.now ?? Date.now)());
  }
  if (provider === 'anthropic') {
    return tried('anthropic', {
      localModels: await anthropicLocalModels(fetchImpl, key, base, opts.anthropicWorkspaceId),
    });
  }
  return elevenLabsCatalog(
    fetchImpl,
    key,
    base,
    opts.speechStreamProbe ?? elevenLabsStreamProbe(base),
  );
}

/**
 * This host's latest read of each provider it has a key for. `refresh` reads
 * one provider again; a provider with no key here is dropped, so Settings
 * never shows a read this host can no longer make.
 */
export class VoiceCatalogStore {
  private entries: VoiceCatalog = {};

  constructor(
    private readonly opts: {
      key: (provider: CatalogProvider) => KeySource;
      anthropicWorkspace?: () => string | undefined;
      onChange: () => void;
      onError?: (provider: CatalogProvider, message: string) => void;
      fetchImpl?: CatalogFetch;
      endpoints?: Partial<CatalogEndpoints>;
      speechStreamProbe?: SpeechStreamProbe;
      now?: () => number;
    },
  ) {}

  snapshot(): VoiceCatalog {
    return structuredClone(this.entries);
  }

  entry(provider: CatalogProvider): VoiceCatalogEntry | undefined {
    return this.entries[provider];
  }

  async refresh(provider: CatalogProvider): Promise<void> {
    const now = this.opts.now ?? Date.now;
    try {
      // Inside the try: the key is asked of the server, and the server can say no.
      const key = await readKey(this.opts.key(provider));
      if (key === undefined) {
        if (this.entries[provider] !== undefined) {
          delete this.entries[provider];
          this.opts.onChange();
        }
        return;
      }
      const workspace = provider === 'anthropic' ? this.opts.anthropicWorkspace?.() : undefined;
      const read = await readVoiceCatalog(provider, key, {
        ...(workspace ? { anthropicWorkspaceId: workspace } : {}),
        ...(this.opts.fetchImpl ? { fetchImpl: this.opts.fetchImpl } : {}),
        ...(this.opts.endpoints ? { endpoints: this.opts.endpoints } : {}),
        ...(this.opts.speechStreamProbe ? { speechStreamProbe: this.opts.speechStreamProbe } : {}),
        now,
      });
      this.entries[provider] = { ...read, at: now() };
    } catch (err) {
      const message = (err as Error).message;
      this.entries[provider] = { error: message, at: now() };
      this.opts.onError?.(provider, message);
    }
    this.opts.onChange();
  }

  async refreshAll(): Promise<void> {
    await Promise.all(CatalogProvider.options.map((p) => this.refresh(p)));
  }
}

/**
 * A Local setup's text model must, once this host has read the provider's
 * list, be one the provider still lists: the model is named, never swapped.
 * Any model the provider lists may be chosen; one with no price in wire's
 * `LOCAL_MODELS` runs, and its call cost is unknown.
 */
function localChoiceRefusal(
  setup: LocalSetup,
  catalog: VoiceCatalogEntry | undefined,
): string | null {
  const { provider, id } = setup.model;
  if (provider === SUBSCRIPTION_PROVIDER) {
    return LOCAL_MODELS.some((m) => m.provider === provider && m.id === id)
      ? null
      : `The saved Thinking model, ${id}, is not offered on the Claude subscription. Choose another in Settings → Voice calls → Thinking model.`;
  }
  if (!LocalModelProvider.isKnown(provider)) {
    return `The saved Thinking model's provider, ${provider}, was set on a newer version of Patch, and this host does not know it. Update this host to use it.`;
  }
  if (catalog?.localModels !== undefined && !catalog.localModels.some((m) => m.id === id)) {
    const closed = catalog.unavailableLocalModels?.find((m) => m.id === id);
    const why = closed?.reason ?? `${CATALOG_PROVIDER_LABEL[provider]} no longer lists it`;
    return `The saved Thinking model, ${localModelLabel(provider, id, closed?.label)}, is unavailable: ${why.replace(/\.?\s*$/, '.')} Choose another in Settings → Voice calls → Thinking model.`;
  }
  return null;
}

/**
 * Why the voice agent setup cannot open a session on this host, or null. A
 * stored model, voice or listed sound choice (a speech model) the provider no
 * longer offers is refused, naming it, never swapped (spec/07 § The voice
 * agent). Judged only against a read this host has: with none (not read yet,
 * or the read failed) the provider decides.
 */
export function voiceAgentChoiceRefusal(
  agent: VoiceAgentSetting,
  catalog: VoiceCatalogEntry | undefined,
): string | null {
  // A Local call's voice and speech engines are the host's own; its text model is the provider's.
  const local = localAgent(agent);
  if (local !== null) return localChoiceRefusal(local, catalog);
  const { provider, setup } = hostedAgent(agent)!;
  const engine = VOICE_AGENT_ENGINES[provider];
  if (setup.model === undefined) {
    return `No ${engine.label} model is chosen for the voice agent. Choose one in Settings → Voice calls.`;
  }
  if (catalog === undefined || catalog.error !== undefined) return null;
  const chosen: Array<{ what: string; value: unknown; list: CatalogItem[] | undefined }> = [
    { what: 'model', value: setup.model, list: catalog.models },
    { what: 'voice', value: setup.voice, list: catalog.voices },
    ...engine.controls.flatMap((c) =>
      c.kind === 'list'
        ? [{ what: c.label.toLowerCase(), value: setup.sound[c.key], list: catalog[c.list] }]
        : [],
    ),
  ];
  for (const { what, value, list } of chosen) {
    if (typeof value !== 'string' || list === undefined) continue;
    if (!list.some((item) => item.id === value)) {
      return `The voice agent's ${what} ${value} is no longer offered by ${engine.label}. Choose another in Settings → Voice calls.`;
    }
  }
  return null;
}
