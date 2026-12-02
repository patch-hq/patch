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

import {
  CATALOG_PROVIDER_LABEL,
  CatalogProvider,
  GEMINI_VOICES,
  LOCAL_MODELS,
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
  type VoiceAgentSetting,
  type VoiceCatalog,
  type VoiceCatalogEntry,
  voiceModelPrice,
} from '@patch/wire/audio';

import { deepgramVoices, DEEPGRAM_SPEECH_MODEL } from './deepgram-tts.js';
import { deepinfraKokoroVoices, DEEPINFRA_KOKORO_MODEL } from './deepinfra-tts.js';

export type CatalogFetch = (url: string, init: RequestInit) => Promise<Response>;

export type CatalogEndpoints = Record<CatalogProvider, string>;

export const CATALOG_ENDPOINTS: CatalogEndpoints = {
  gemini: 'https://generativelanguage.googleapis.com',
  openai: 'https://api.openai.com',
  elevenlabs: 'https://api.elevenlabs.io',
  groq: 'https://api.groq.com',
  anthropic: 'https://api.anthropic.com',
  deepgram: 'https://api.deepgram.com',
  deepinfra: 'https://api.deepinfra.com',
};

async function getJson(
  fetchImpl: CatalogFetch,
  url: string,
  headers: Record<string, string>,
  what: string,
): Promise<unknown> {
  const res = await fetchImpl(url, { headers });
  if (!res.ok) {
    const text = (await res.text().catch(() => '')).slice(0, 300);
    throw new Error(`${what}: HTTP ${res.status}${text ? ` — ${text}` : ''}`);
  }
  return res.json();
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
    const body = (await getJson(
      fetchImpl,
      url,
      { 'x-goog-api-key': key },
      'Gemini model list failed',
    )) as {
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

/** OpenAI's Realtime models (the voice agent) and its text to speech models (direct calls). */
async function openaiModels(
  fetchImpl: CatalogFetch,
  key: string,
  base: string,
): Promise<{ models: CatalogItem[]; speechModels: CatalogItem[]; localModels: CatalogItem[] }> {
  const body = (await getJson(
    fetchImpl,
    `${base}/v1/models`,
    { authorization: `Bearer ${key}` },
    'OpenAI model list failed',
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
    'Groq model list failed',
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
): Promise<CatalogItem[]> {
  const ids: { id: string; label: string | undefined }[] = [];
  let after: string | undefined;
  do {
    const body = (await getJson(
      fetchImpl,
      `${base}/v1/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ''}`,
      { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      'Anthropic model list failed',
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

/** ElevenLabs Agents' LLMs, its voices (every page) and its speech models. */
async function elevenLabsCatalog(
  fetchImpl: CatalogFetch,
  key: string,
  base: string,
): Promise<Pick<VoiceCatalogEntry, 'models' | 'voices' | 'speechModels' | 'transcriptionModels'>> {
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
      'ElevenLabs voice list failed',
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

  const tts = (await getJson(
    fetchImpl,
    `${base}/v1/models`,
    headers,
    'ElevenLabs speech model list failed',
  )) as { model_id?: string; name?: string; can_do_text_to_speech?: boolean }[];
  if (!Array.isArray(tts)) throw new Error('ElevenLabs speech model list failed: not a list');
  const speechModels = tts.flatMap((m) =>
    m.model_id && m.can_do_text_to_speech ? [{ id: m.model_id, label: m.name || m.model_id }] : [],
  );
  // ElevenLabs' API lists no speech to text models; Scribe's is the one its
  // speech to text reference names.
  return {
    models,
    voices: voices.sort(byLabel),
    speechModels,
    transcriptionModels: documented(['scribe_v2']),
  };
}

/** Deepgram's speech for a direct call: its Aura-2 model and voices, from its model list. */
async function deepgramCatalog(
  fetchImpl: CatalogFetch,
  key: string,
  base: string,
): Promise<Pick<VoiceCatalogEntry, 'voices' | 'speechModels'>> {
  const body = await getJson(
    fetchImpl,
    `${base}/v1/models`,
    { authorization: `Token ${key}` },
    'Deepgram model list failed',
  );
  const voices = deepgramVoices(body);
  return {
    speechModels: voices.length > 0 ? [{ id: DEEPGRAM_SPEECH_MODEL, label: 'Aura-2' }] : [],
    voices: voices.map((v) => ({ id: v.id, label: v.name })),
  };
}

/** Kokoro on DeepInfra for a direct call: the model and the voices DeepInfra's description of it lists. */
async function deepinfraCatalog(
  fetchImpl: CatalogFetch,
  key: string,
  base: string,
): Promise<Pick<VoiceCatalogEntry, 'voices' | 'speechModels'>> {
  const body = (await getJson(
    fetchImpl,
    `${base}/models/${DEEPINFRA_KOKORO_MODEL}`,
    { authorization: `Bearer ${key}` },
    'DeepInfra model read failed',
  )) as { model_name?: string };
  const model = body.model_name ?? DEEPINFRA_KOKORO_MODEL;
  return {
    speechModels: [{ id: model, label: model }],
    voices: deepinfraKokoroVoices(body).map((v) => ({ id: v.id, label: v.name })),
  };
}

const documented = (names: readonly string[]): CatalogItem[] =>
  names.map((n) => ({ id: n, label: n }));

/** One read of a provider. Throws with the provider's own reason. */
export async function readVoiceCatalog(
  provider: CatalogProvider,
  key: string,
  opts: { fetchImpl?: CatalogFetch; endpoints?: Partial<CatalogEndpoints> } = {},
): Promise<Omit<VoiceCatalogEntry, 'at' | 'error'>> {
  const fetchImpl = opts.fetchImpl ?? (fetch as CatalogFetch);
  const base = { ...CATALOG_ENDPOINTS, ...opts.endpoints }[provider];
  if (provider === 'gemini') {
    return { ...(await geminiModels(fetchImpl, key, base)), voices: documented(GEMINI_VOICES) };
  }
  if (provider === 'openai') {
    return {
      ...(await openaiModels(fetchImpl, key, base)),
      voices: documented(OPENAI_VOICES),
      speechVoices: documented(OPENAI_TTS_VOICES),
    };
  }
  if (provider === 'groq') {
    return groqModels(fetchImpl, key, base);
  }
  if (provider === 'anthropic') {
    return { localModels: await anthropicLocalModels(fetchImpl, key, base) };
  }
  if (provider === 'deepgram') return deepgramCatalog(fetchImpl, key, base);
  if (provider === 'deepinfra') return deepinfraCatalog(fetchImpl, key, base);
  return elevenLabsCatalog(fetchImpl, key, base);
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
      key: (provider: CatalogProvider) => string | undefined;
      onChange: () => void;
      onError?: (provider: CatalogProvider, message: string) => void;
      fetchImpl?: CatalogFetch;
      endpoints?: Partial<CatalogEndpoints>;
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
    const key = this.opts.key(provider);
    const now = this.opts.now ?? Date.now;
    if (key === undefined) {
      if (this.entries[provider] !== undefined) {
        delete this.entries[provider];
        this.opts.onChange();
      }
      return;
    }
    try {
      const read = await readVoiceCatalog(provider, key, {
        ...(this.opts.fetchImpl ? { fetchImpl: this.opts.fetchImpl } : {}),
        ...(this.opts.endpoints ? { endpoints: this.opts.endpoints } : {}),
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
      : `The Local voice agent's model ${id} is not offered on the Claude subscription. Choose another in Settings → Voice calls.`;
  }
  if (catalog?.localModels !== undefined && !catalog.localModels.some((m) => m.id === id)) {
    return `The Local voice agent's model ${id} is no longer offered by ${CATALOG_PROVIDER_LABEL[provider]}. Choose another in Settings → Voice calls.`;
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
