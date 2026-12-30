// spec/07 § Call cost — what one sustained voice session used and what it cost.
// ElevenLabs agent calls are not priced here: their real charge is read from ElevenLabs.
//
// Call models are priced from wire's VOICE_MODEL_PRICES, the Local agent's text
// models from LOCAL_MODELS (US dollars per million tokens, as published). A model that is not in the
// table is costed as `null` — "price unknown" — never guessed (NO FALLBACK).

import { directCallSummary, DirectSttEngine, DirectTtsEngine } from '@patch/wire/direct-call';
import type { DirectCallUsage } from '@patch/wire';
import { formatUsd, LOCAL_MODELS, voiceModelPrice, type LiveCallCost } from '@patch/wire/audio';
import type { ModelPrice, Open, TtsBackendId } from '@patch/wire';

/** Tokens one engine used, by kind, summed over the session. */
export interface EngineTokens {
  textIn: number;
  audioIn: number;
  /** Camera or screen frames sent into the call. */
  imageIn: number;
  cachedIn: number;
  textOut: number;
  audioOut: number;
}

export const ZERO_TOKENS: EngineTokens = {
  textIn: 0,
  audioIn: 0,
  imageIn: 0,
  cachedIn: 0,
  textOut: 0,
  audioOut: 0,
};

export function addTokens(a: EngineTokens, b: EngineTokens): EngineTokens {
  return {
    textIn: a.textIn + b.textIn,
    audioIn: a.audioIn + b.audioIn,
    imageIn: a.imageIn + b.imageIn,
    cachedIn: a.cachedIn + b.cachedIn,
    textOut: a.textOut + b.textOut,
    audioOut: a.audioOut + b.audioOut,
  };
}

/** USD per 1M tokens for the Local agent's text models (wire LOCAL_MODELS); call models are priced in wire's VOICE_MODEL_PRICES. */
const TOKEN_PRICES: Record<string, EngineTokens> = {};

// The Local voice agent's text models (wire LOCAL_MODELS): text only, no audio tokens.
for (const m of LOCAL_MODELS) {
  // A subscription model has no price; its calls are costed as `subscription` (tokens only).
  if (m.usdPerMTok === undefined) continue;
  TOKEN_PRICES[m.id] = {
    textIn: m.usdPerMTok.input,
    audioIn: 0,
    imageIn: 0,
    cachedIn: m.usdPerMTok.cachedInput,
    textOut: m.usdPerMTok.output,
    audioOut: 0,
  };
}

/** Groq bills each transcription request for at least 10 s (console.groq.com/docs/speech-to-text). */
export const GROQ_MIN_BILLED_SECONDS = 10;
/**
 * Speech to text, USD per second of billed audio. Groq: $0.04 and $0.111 an hour,
 * checked 2026-11-28. Deepgram nova-3 pre-recorded, pay as you go, $0.0043 a
 * minute (deepgram.com/pricing), checked 2026-12-07. OpenAI's estimated cost
 * a minute (openai.com/api/pricing): gpt-4o-transcribe $0.006,
 * gpt-4o-mini-transcribe $0.003, whisper-1 $0.006, checked 2026-12-07.
 */
const STT_USD_PER_SECOND: Record<string, number> = {
  'whisper-large-v3-turbo': 0.04 / 3600,
  'whisper-large-v3': 0.111 / 3600,
  'nova-3': 0.0043 / 60,
  // Deepgram Flux streaming, pay as you go: English $0.0065 a minute, multilingual $0.0078
  // (deepgram.com/pricing, checked 2026-12-20). Billed by the audio streamed.
  'flux-general-en': 0.0065 / 60,
  'flux-general-multi': 0.0078 / 60,
  'gpt-4o-transcribe': 0.006 / 60,
  'gpt-4o-mini-transcribe': 0.003 / 60,
  'whisper-1': 0.006 / 60,
};

const modelKey = (model: string): string => model.replace(/^models\//, '');

/** Dollar cost of `tokens` on `model`, or `null` when the model's price is unknown. */
export function engineCostUsd(model: string, tokens: EngineTokens): number | null {
  const p = voiceModelPrice(model) ?? TOKEN_PRICES[modelKey(model)];
  if (!p) return null;
  return (
    (tokens.textIn * p.textIn +
      tokens.audioIn * p.audioIn +
      tokens.imageIn * ('imageIn' in p ? p.imageIn : 0) +
      tokens.cachedIn * p.cachedIn +
      tokens.textOut * p.textOut +
      tokens.audioOut * p.audioOut) /
    1_000_000
  );
}

/** Speech-to-text use on `backend: local`. */
export interface SttUsage {
  requests: number;
  audioSeconds: number;
  billedSeconds: number;
}

/**
 * Dollar cost of `stt` on `model`, or `null` when the model is not in the table.
 * Only Groq's, Deepgram's nova-3 and OpenAI's are: ElevenLabs Scribe is billed in plan credits whose
 * dollar rate is not published per hour, and the meeting engines are not
 * priced here, so their usage is recorded and their cost is unknown, never guessed.
 */
export function sttCostUsd(stt: SttUsage, model: string): number | null {
  const perSecond = STT_USD_PER_SECOND[model];
  return perSecond === undefined ? null : stt.billedSeconds * perSecond;
}

/** OpenAI speech, USD per character (tts-1 $15, tts-1-hd $30 per million; checked 2026-11-28). gpt-4o-mini-tts is priced by tokens, which a character count cannot give. */
const OPENAI_TTS_USD_PER_CHAR: Record<string, number> = {
  'tts-1': 15 / 1_000_000,
  'tts-1-hd': 30 / 1_000_000,
};

/**
 * A direct call's speech (spec/07 § Call cost): what its cloud engines were
 * sent, as the device counted it. An on-device engine has no requests: it
 * costs nothing.
 */
export interface DirectCallSpeech {
  stt: {
    /** Open: a device on a newer build can use an engine this host has no price for. */
    engine: Open<DirectSttEngine>;
    model: string;
    requests: number;
    audioSeconds: number;
    billedSeconds: number;
  };
  tts: {
    /** Open: a device on a newer build can use an engine this host has no price for. */
    engine: Open<DirectTtsEngine>;
    model: string;
    requests: number;
    characters: number;
    /** Audio the pieces came back as; only an engine billed by the audio (Gemini) has it. */
    audioSeconds?: number;
  };
}

const CLOUD_ENGINES = new Set([
  'groq',
  'elevenlabs',
  'deepgram',
  'openai',
  'deepinfra',
  'deepgram-flux',
]);

/**
 * What DeepInfra currently charges for a model, as a host read it from DeepInfra's
 * own list (`VoiceCatalogEntry.modelPrices`). A model it lists no price for has none.
 */
export type SpeechPrices = (model: string) => ModelPrice | undefined;

/** The dollars `quantity` (characters or seconds, as the price counts) of a DeepInfra model cost; `null` when its price is unknown or counts the other thing. */
function deepinfraUsd(
  price: ModelPrice | undefined,
  per: ModelPrice['per'],
  quantity: number,
): number | null {
  return price?.per === per ? quantity * price.usd : null;
}

/** What Groq bills for one request: at least 10 s, whatever the clip's length; every other engine bills the audio. */
export function billedSeconds(engine: Open<DirectSttEngine>, audioSeconds: number): number {
  return engine === 'groq' ? Math.max(GROQ_MIN_BILLED_SECONDS, audioSeconds) : audioSeconds;
}

/** The dollars `billed` seconds of cloud speech to text cost; `null` when the engine or model has no price here. */
export function directSttUsd(
  engine: Open<DirectSttEngine>,
  model: string,
  billed: number,
  prices?: SpeechPrices,
): number | null {
  // An engine a newer build added has no price here: unknown, said as unknown.
  if (!DirectSttEngine.isKnown(engine)) return null;
  if (!CLOUD_ENGINES.has(engine)) return 0;
  if (engine === 'deepinfra') return deepinfraUsd(prices?.(model), 'second', billed);
  return sttCostUsd({ requests: 1, audioSeconds: billed, billedSeconds: billed }, model);
}

/** The dollars `characters` of cloud text to speech cost; `null` when the engine or model has no price here. */
export function directTtsUsd(
  engine: Open<DirectTtsEngine>,
  model: string,
  characters: number,
  audioSeconds?: number,
  prices?: SpeechPrices,
): number | null {
  // An engine a newer build added has no price here: unknown, said as unknown.
  if (!DirectTtsEngine.isKnown(engine)) return null;
  if (engine === 'kokoro' || engine === 'android') return 0;
  if (engine === 'deepinfra') return deepinfraUsd(prices?.(model), 'character', characters);
  if (engine === 'elevenlabs') return speechCostUsd(model, characters);
  if (engine === 'gemini') {
    return audioSeconds === undefined ? null : ttsAudioUsd('gemini', audioSeconds);
  }
  if (engine !== 'openai') return ttsCharacterUsd(engine, characters);
  const perChar = OPENAI_TTS_USD_PER_CHAR[model];
  return perChar === undefined ? null : characters * perChar;
}

/** The dollars of a direct call's speech; `null` when a cloud engine it used has no price here. */
export function directSpeechUsd(speech: DirectCallSpeech, prices?: SpeechPrices): number | null {
  const { stt, tts } = speech;
  const sttUsd =
    stt.requests > 0 ? directSttUsd(stt.engine, stt.model, stt.billedSeconds, prices) : 0;
  const ttsUsd =
    tts.requests > 0
      ? directTtsUsd(tts.engine, tts.model, tts.characters, tts.audioSeconds, prices)
      : 0;
  return sttUsd === null || ttsUsd === null ? null : sttUsd + ttsUsd;
}

/** ElevenLabs credits a direct call's speech used (text to speech on ElevenLabs only). */
export function directSpeechCredits(speech: DirectCallSpeech): number {
  if (speech.tts.engine !== 'elevenlabs') return 0;
  return speechCredits(speech.tts.model, speech.tts.characters) ?? 0;
}

/** What a Local call's text to speech was asked to say and produced. */
export interface CascadeSpeech {
  backend: TtsBackendId;
  /** The model that spoke, where the price depends on it (ElevenLabs). */
  model?: string;
  characters: number;
  audioSeconds: number;
  /** DeepInfra only: dollars a character cost on `model`; `null` = DeepInfra lists no such price. */
  usdPerCharacter?: number | null;
}

/**
 * The dollars of a Local call's text to speech: Kokoro runs on the host and costs
 * nothing; OpenAI and Gemini by the audio they made; ElevenLabs, Deepgram,
 * DeepInfra (at the price it listed for the model), Cartesia and Google Cloud by character.
 */
export function cascadeSpeechUsd(speech: CascadeSpeech): number | null {
  switch (speech.backend) {
    case 'kokoro':
      return 0;
    case 'openai':
    case 'gemini':
      return ttsAudioUsd(speech.backend, speech.audioSeconds);
    case 'elevenlabs':
      return speech.model === undefined ? null : speechCostUsd(speech.model, speech.characters);
    case 'deepinfra':
      return speech.usdPerCharacter == null ? null : speech.characters * speech.usdPerCharacter;
    default:
      return ttsCharacterUsd(speech.backend, speech.characters);
  }
}

/** What the session's engine reports on close. */
export interface EngineCosting {
  backend: 'local' | 'cascade' | 'gemini' | 'openai' | 'elevenlabs';
  /** Local calls only: what the call's text to speech made. */
  tts?: CascadeSpeech;
  model: string;
  tokens: EngineTokens | null;
  /** Local calls only: the text model ran on the account's Claude subscriptions, so its tokens cost no dollars. */
  subscription?: true;
  stt: SttUsage | null;
  /** Local calls only: the speech to text model `stt` was billed on; absent for an engine with no price. */
  sttModel?: string;
  /** ElevenLabs only: seconds the agent conversation was open (what it bills by). */
  agentSeconds?: number;
  /**
   * ElevenLabs only: the conversation ids, to ask ElevenLabs what it charged.
   * One per provider session; a call that reached a provider's session limit
   * has more than one (spec/07 § A provider's session limit).
   */
  conversationIds?: string[];
}

const addStt = (a: SttUsage, b: SttUsage): SttUsage => ({
  requests: a.requests + b.requests,
  audioSeconds: a.audioSeconds + b.audioSeconds,
  billedSeconds: a.billedSeconds + b.billedSeconds,
});

/**
 * What one call used across its provider sessions, oldest first: a provider's
 * session limit ends a session and the call goes on in the next, so the call's
 * cost is all of them. Every part is the same provider and model.
 */
export function mergeEngineCostings(parts: EngineCosting[]): EngineCosting {
  const [first, ...rest] = parts;
  if (first === undefined) throw new Error('a call has at least one provider session to cost');
  return rest.reduce<EngineCosting>((a, b) => {
    if (a.backend !== b.backend || a.model !== b.model) {
      throw new Error(
        `a call's provider sessions share one engine, got ${a.backend}/${a.model} and ${b.backend}/${b.model}`,
      );
    }
    const agentSeconds =
      a.agentSeconds === undefined && b.agentSeconds === undefined
        ? undefined
        : (a.agentSeconds ?? 0) + (b.agentSeconds ?? 0);
    const conversationIds = [...(a.conversationIds ?? []), ...(b.conversationIds ?? [])];
    return {
      backend: a.backend,
      model: a.model,
      tokens: a.tokens && b.tokens ? addTokens(a.tokens, b.tokens) : (a.tokens ?? b.tokens),
      stt: a.stt && b.stt ? addStt(a.stt, b.stt) : (a.stt ?? b.stt),
      ...(a.tts !== undefined || b.tts !== undefined
        ? {
            tts: {
              backend: (a.tts ?? b.tts)!.backend,
              characters: (a.tts?.characters ?? 0) + (b.tts?.characters ?? 0),
              audioSeconds: (a.tts?.audioSeconds ?? 0) + (b.tts?.audioSeconds ?? 0),
            },
          }
        : {}),
      ...(agentSeconds !== undefined ? { agentSeconds } : {}),
      ...(conversationIds.length > 0 ? { conversationIds } : {}),
    };
  }, first);
}

/** What ElevenLabs reported for a call and the plan after it. A failed lookup is `error`, never a guess. */
export type RealCharge =
  | {
      credits: number;
      /** Dollars, set only when the plan is paying by usage. */
      usd: number | null;
      creditsLeft: number | null;
      /** Why `creditsLeft` is missing. */
      leftError?: string;
    }
  | { error: string };

/**
 * What ElevenLabs charged across a call's conversations, oldest first. One that
 * could not be read makes the whole call's charge unknown, never a partial sum.
 */
export function mergeRealCharges(charges: RealCharge[]): RealCharge {
  const failed = charges.flatMap((c) => ('error' in c ? [c.error] : []));
  if (failed.length > 0) return { error: failed.join('; ') };
  const ok = charges as Exclude<RealCharge, { error: string }>[];
  const last = ok[ok.length - 1]!;
  return {
    credits: ok.reduce((n, c) => n + c.credits, 0),
    usd: ok.every((c) => c.usd !== null) ? ok.reduce((n, c) => n + (c.usd ?? 0), 0) : null,
    creditsLeft: last.creditsLeft,
    ...(last.leftError !== undefined ? { leftError: last.leftError } : {}),
  };
}

/** One costed session, as stored on disk and summarised into the chat. */
export interface CallCosting {
  sessionId: string;
  chatId: string;
  surfaceKind: string;
  startedAt: number;
  endedAt: number;
  backend: 'local' | 'cascade' | 'gemini' | 'openai' | 'elevenlabs' | 'direct';
  /** A Local call: its text to speech. */
  tts?: CascadeSpeech;
  /** A Local call: its dollars by part, for the call's line. */
  parts?: CascadeParts;
  model: string;
  tokens: EngineTokens | null;
  /** A Local call whose text model ran on Claude subscriptions: its tokens are subscription usage, not dollars. */
  subscription?: true;
  stt: SttUsage | null;
  agentSeconds?: number;
  conversationIds?: string[];
  /** `null` = the engine's price is unknown. */
  engineUsd: number | null;
  /** ElevenLabs: what the call really cost, from ElevenLabs. */
  real?: RealCharge;
  /** Requests the fast voice handed to the chat's agent; absent on records from before this was counted. */
  handoffs?: number;
  /** A direct call: its speech engines and what their cloud requests were sent. */
  direct?: DirectCallSpeech;
}

/** Cost a direct call (spec/07 § Call cost): its cloud speech, priced from the tables above. */
export function costDirectCall(args: {
  sessionId: string;
  chatId: string;
  surfaceKind: string;
  startedAt: number;
  endedAt: number;
  usage: DirectCallUsage;
  prices?: SpeechPrices;
}): CallCosting {
  const { stt, tts } = args.usage;
  const seconds = stt.utteranceSeconds;
  const speech: DirectCallSpeech = {
    stt: {
      engine: stt.engine,
      model: stt.model,
      requests: seconds.length,
      audioSeconds: seconds.reduce((a, b) => a + b, 0),
      billedSeconds: seconds.reduce((a, b) => a + billedSeconds(stt.engine, b), 0),
    },
    tts: {
      engine: tts.engine,
      model: tts.model,
      requests: tts.requests,
      characters: tts.characters,
      ...(tts.audioSeconds !== undefined ? { audioSeconds: tts.audioSeconds } : {}),
    },
  };
  return {
    sessionId: args.sessionId,
    chatId: args.chatId,
    surfaceKind: args.surfaceKind,
    startedAt: args.startedAt,
    endedAt: args.endedAt,
    backend: 'direct',
    model: `${speech.stt.model} → ${speech.tts.model}`,
    tokens: null,
    stt: null,
    engineUsd: directSpeechUsd(speech, args.prices),
    direct: speech,
  };
}

/**
 * A Local call (the Local voice agent): the text model's tokens, the speech to
 * text it read and the text to speech it made; `null` when any part is unpriced.
 * `engine.model` is the text model; the speech to text is priced by its own model.
 */
function cascadeUsd(engine: EngineCosting): number | null {
  const { voiceIn, model, voiceOut } = cascadeParts(engine);
  return voiceIn === null || model === null || voiceOut === null
    ? null
    : voiceIn + model + voiceOut;
}

/** A Local call's dollars by part; `null` where that part's price is unknown. */
export interface CascadeParts {
  voiceIn: number | null;
  model: number | null;
  voiceOut: number | null;
}

function cascadeParts(engine: EngineCosting): CascadeParts {
  // A subscription's tokens are used up, not paid for.
  const model = engine.subscription
    ? 0
    : engine.tokens
      ? engineCostUsd(engine.model, engine.tokens)
      : 0;
  const voiceIn = engine.stt ? sttCostUsd(engine.stt, engine.sttModel ?? '') : 0;
  const voiceOut = engine.tts ? cascadeSpeechUsd(engine.tts) : 0;
  return { voiceIn, model, voiceOut };
}

export function costCall(args: {
  sessionId: string;
  chatId: string;
  surfaceKind: string;
  startedAt: number;
  endedAt: number;
  engine: EngineCosting;
  handoffs: number;
}): CallCosting {
  const { engine } = args;
  let engineUsd: number | null;
  if (engine.backend === 'cascade') {
    engineUsd = cascadeUsd(engine);
  } else if (engine.backend === 'local') {
    engineUsd = engine.stt ? sttCostUsd(engine.stt, engine.model) : 0;
  } else if (engine.backend === 'elevenlabs') {
    // Billed in plan credits: the real figure comes from ElevenLabs after the call.
    engineUsd = null;
  } else {
    engineUsd = engine.tokens ? engineCostUsd(engine.model, engine.tokens) : 0;
  }
  return {
    sessionId: args.sessionId,
    chatId: args.chatId,
    surfaceKind: args.surfaceKind,
    startedAt: args.startedAt,
    endedAt: args.endedAt,
    backend: engine.backend,
    model: engine.model,
    tokens: engine.tokens,
    ...(engine.subscription ? { subscription: true as const } : {}),
    stt: engine.stt,
    ...(engine.tts !== undefined ? { tts: engine.tts } : {}),
    ...(engine.backend === 'cascade' ? { parts: cascadeParts(engine) } : {}),
    ...(engine.agentSeconds !== undefined ? { agentSeconds: engine.agentSeconds } : {}),
    ...(engine.conversationIds !== undefined ? { conversationIds: engine.conversationIds } : {}),
    engineUsd,
    handoffs: args.handoffs,
  };
}

const ENGINE_NAMES: Record<string, string> = {
  scribe_v2: 'ElevenLabs Scribe',
  'gemini-2.5-flash-native-audio-preview-12-2025': 'Gemini Flash',
  'gemini-3.1-flash-live-preview': 'Gemini 3.1 Flash',
  'gemini-3.8-live': 'Gemini 3.8',
  'gpt-realtime-2.1': 'OpenAI',
  'gpt-realtime-2.1-mini': 'OpenAI mini',
};

function engineName(c: CallCosting): string {
  if (c.direct) {
    return directCallSummary({
      stt: { engine: c.direct.stt.engine },
      tts: { engine: c.direct.tts.engine },
    });
  }
  if (c.backend === 'cascade') {
    const label = LOCAL_MODELS.find((m) => m.id === c.model)?.label ?? c.model;
    return c.subscription ? `Local ${label} (Claude subscription)` : `Local ${label}`;
  }
  if (c.backend === 'local') return c.model === 'scribe_v2' ? 'ElevenLabs Scribe' : 'Local';
  if (c.backend === 'elevenlabs') return `ElevenLabs ${elevenLabsLlmName(c.model)}`;
  return ENGINE_NAMES[modelKey(c.model)] ?? modelKey(c.model);
}

/** The language model an ElevenLabs agent runs, by family: `claude-sonnet-5-5` is "Sonnet". */
function elevenLabsLlmName(model: string): string {
  const family = /^claude-([a-z]+)-\d/.exec(modelKey(model))?.[1];
  return family === undefined ? modelKey(model) : family[0]!.toUpperCase() + family.slice(1);
}

function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function realChargeParts(real: RealCharge | undefined): string[] {
  if (real === undefined) return ['cost not checked'];
  if ('error' in real) return ['cost unavailable'];
  const out = [`${Math.round(real.credits).toLocaleString('en-GB')} credits`];
  if (real.usd !== null) out.push(formatUsd(real.usd));
  // An unknown balance is left off rather than announced.
  if (real.creditsLeft !== null) {
    out.push(`${Math.round(real.creditsLeft).toLocaleString('en-GB')} left this month`);
  }
  return out;
}

/** What a call that has ended still owes, for its line: absent when nothing. */
export function stillRunning(owed: number): string | null {
  if (owed <= 0) return null;
  return owed === 1 ? '1 answer to come' : `${owed} answers to come`;
}

/**
 * The one quiet line a session leaves in its chat when it ends (spec/07 § Call
 * lines): that it ended, how long it was, what it cost, and what it still owes.
 */
/** Where a Local call's dollars went: "voice in $0.003, model $0.01, voice out $0.34". */
function partsText(p: CascadeParts, subscription: boolean): string {
  const usd = (v: number | null): string => (v === null ? 'unknown' : formatUsd(v));
  return [
    `voice in ${usd(p.voiceIn)}`,
    subscription ? 'model on subscription' : `model ${usd(p.model)}`,
    `voice out ${usd(p.voiceOut)}`,
  ].join(', ');
}

export function callSummaryLine(c: CallCosting, owed = 0): string {
  const parts = [`Call ended · ${formatDuration(c.endedAt - c.startedAt)}`, engineName(c)];
  if (c.backend === 'elevenlabs') {
    parts.push(...realChargeParts(c.real));
  } else {
    const usd = c.engineUsd !== null ? formatUsd(c.engineUsd) : 'cost unknown';
    parts.push(c.parts ? `${usd} (${partsText(c.parts, c.subscription === true)})` : usd);
  }
  if (c.tokens) {
    const tin = c.tokens.textIn + c.tokens.audioIn + c.tokens.imageIn + c.tokens.cachedIn;
    const tout = c.tokens.textOut + c.tokens.audioOut;
    // An engine that reports no tokens says nothing, not "0 tokens".
    if (tin + tout > 0) {
      parts.push(
        `${tin.toLocaleString('en-GB')} ${c.subscription ? 'subscription tokens' : 'tokens'} in / ${tout.toLocaleString('en-GB')} out`,
      );
    }
  }
  const running = stillRunning(owed);
  if (running !== null) parts.push(running);
  return parts.join(' · ');
}

/**
 * One call's parts as one costing, for its one line (spec/07 § Call lines): a call
 * that moved between devices, or was paused and resumed, ran as several sessions
 * or several devices' engines. From its first start to its last end; dollars,
 * tokens and parts added up, any unknown price making the total unknown. Named
 * by its first part.
 */
export function mergeCallCostings(all: CallCosting[]): CallCosting {
  const first = all[0];
  if (first === undefined) throw new Error('a call with no parts has nothing to cost');
  if (all.length === 1) return first;
  const sum = (vals: (number | null)[]): number | null =>
    vals.some((v) => v === null) ? null : vals.reduce<number>((a, v) => a + v!, 0);
  const tokens = all.flatMap((c) => (c.tokens ? [c.tokens] : []));
  const cascade = all.flatMap((c) => (c.parts ? [c.parts] : []));
  const reals = all.map((c) => c.real);
  const merged: CallCosting = {
    ...first,
    startedAt: Math.min(...all.map((c) => c.startedAt)),
    endedAt: Math.max(...all.map((c) => c.endedAt)),
    engineUsd: sum(all.map((c) => c.engineUsd)),
    tokens: tokens.length === 0 ? null : tokens.reduce(addTokens),
  };
  if (cascade.length > 0) {
    merged.parts = {
      voiceIn: sum(cascade.map((p) => p.voiceIn)),
      model: sum(cascade.map((p) => p.model)),
      voiceOut: sum(cascade.map((p) => p.voiceOut)),
    };
  }
  if (reals.some((r) => r !== undefined)) {
    // A part whose charge was never looked up leaves the whole call's charge unchecked.
    if (reals.every((r) => r !== undefined)) merged.real = mergeRealCharges(reals as RealCharge[]);
    else delete merged.real;
  }
  return merged;
}

/** Total spend of one costed session; an unknown engine price counts as nothing. */
export function callTotalUsd(c: CallCosting): number {
  if (c.real && 'usd' in c.real && c.real.usd !== null) return c.real.usd;
  return c.engineUsd ?? 0;
}

/**
 * Text-to-speech on ElevenLabs: $0.08 per 1,000 credits, the rate every plan's
 * credits and pay-as-you-go top-ups convert at (https://elevenlabs.io/pricing/api,
 * read 2026-12-02: v4, v3 and Multilingual v2 $0.08 per 1,000 characters, Flash
 * and Turbo $0.04). Flash and Turbo models bill half a credit a character, the
 * others one. A model not in the table is `null` — price unknown — never
 * guessed (NO FALLBACK).
 */
export const ELEVENLABS_USD_PER_CREDIT = 0.08 / 1_000;
const ELEVENLABS_CREDITS_PER_CHAR: Record<string, number> = {
  eleven_flash_v2_5: 0.5,
  eleven_flash_v2: 0.5,
  eleven_turbo_v2_5: 0.5,
  eleven_turbo_v2: 0.5,
  eleven_multilingual_v2: 1,
  eleven_v3: 1,
  eleven_v3_conversational: 0.5,
  eleven_v4: 1,
  eleven_v4_turbo: 0.5,
};

/** One synthesis request to a paid speech provider, as the ledger keeps it. */
export interface SpeechUsage {
  kind: 'tts';
  provider: Exclude<TtsBackendId, 'kokoro'>;
  model: string;
  characters: number;
  /** The audio the request made, for providers that bill by it. */
  audioSeconds?: number;
  at: number;
  /** `null` = the model's price is unknown. */
  usd: number | null;
}

/** ElevenLabs credits one synthesis used; `null` = the model's rate is unknown. */
export function speechCredits(model: string, characters: number): number | null {
  const perChar = ELEVENLABS_CREDITS_PER_CHAR[model];
  return perChar === undefined ? null : characters * perChar;
}

export function speechCostUsd(model: string, characters: number): number | null {
  const perChar = ELEVENLABS_CREDITS_PER_CHAR[model];
  if (perChar === undefined) return null;
  return characters * perChar * ELEVENLABS_USD_PER_CREDIT;
}

/**
 * What OpenAI's gpt-4o-mini-tts and Gemini's speech models cost a minute of
 * audio, as an estimate from their published token rates (~$0.015 a minute
 * each); the text a request reads in is a negligible part of it.
 */
const TTS_USD_PER_AUDIO_MINUTE = { openai: 0.015, gemini: 0.015 } as const;

export function ttsAudioUsd(
  provider: keyof typeof TTS_USD_PER_AUDIO_MINUTE,
  seconds: number,
): number {
  return (seconds / 60) * TTS_USD_PER_AUDIO_MINUTE[provider];
}

/**
 * Speech billed by the characters of text it reads, USD per character, read
 * 2026-12-05: Deepgram Aura-2 $0.030 per 1,000 (https://deepgram.com/pricing);
 * Cartesia Sonic is sold as credits, one a character, and the Pro plan's $5 buys
 * 100,000 ($0.05 per 1,000; the Startup and Scale plans' included credits work
 * out lower, $0.039 and $0.037; https://cartesia.ai/pricing); Google Cloud
 * Text-to-Speech Neural2 $16 and Chirp 3 HD $30 per million
 * (https://cloud.google.com/text-to-speech/pricing; the free monthly allowance
 * is not deducted, so these are the rate beyond it).
 */
export const TTS_USD_PER_CHARACTER = {
  deepgram: 0.03 / 1_000,
  cartesia: 0.05 / 1_000,
  'google-neural2': 16 / 1_000_000,
  'google-chirp3': 30 / 1_000_000,
} as const;

export function ttsCharacterUsd(
  provider: keyof typeof TTS_USD_PER_CHARACTER,
  characters: number,
): number {
  return characters * TTS_USD_PER_CHARACTER[provider];
}

/** ElevenLabs Agents bill $0.08 a call minute on every plan; the LLM's own charge, from credits, is read after the call. */
export const ELEVENLABS_AGENT_USD_PER_MINUTE = 0.08;

/**
 * What a running call has cost so far, from what its provider sessions have
 * reported (spec/07 § Call cost), priced from the same tables as the call's
 * line. `usd: null` when the price is not known: a model not in the table, or an engine
 * whose usage is not priced. A figure that leaves out a charge the provider
 * only reports at the end (ElevenLabs' LLM credits) is marked an estimate.
 */
export function liveCallCost(engine: EngineCosting): LiveCallCost {
  if (engine.backend === 'elevenlabs') {
    const minutes = (engine.agentSeconds ?? 0) / 60;
    return { usd: minutes * ELEVENLABS_AGENT_USD_PER_MINUTE, estimate: true };
  }
  if (engine.backend === 'cascade') return { usd: cascadeUsd(engine), estimate: false };
  const usd =
    engine.backend === 'local'
      ? engine.stt
        ? sttCostUsd(engine.stt, engine.model)
        : 0
      : engine.tokens
        ? engineCostUsd(engine.model, engine.tokens)
        : 0;
  return { usd, estimate: false };
}
