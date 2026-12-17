// What each voice engine offers, described once (spec/07 § The voice agent,
// § Direct calls). A description lists the engine's "how it sounds" controls,
// in Settings order, each with its kind, its bounds and default, and the field
// of the provider's own config it sets. That one description drives Settings
// on web, desktop and the phone (a generic renderer per surface) and the
// host's provider config (`soundConfig`), so no surface or session carries a
// branch per provider for what a control is or does.

import { z } from 'zod';
import { openEnum } from './openEnum.js';
import { SpeechToTextEngine } from './speechToTextEngine.js';
import { TtsBackendId } from './tts.js';

export type SoundValue = number | boolean | string;

interface ControlBase {
  key: string;
  label: string;
  /**
   * Where the value goes in the provider's config, as a dotted path from the
   * root the engine's session merges sound into. Absent: the value is not
   * sent as a field (tone goes into the instructions).
   */
  field?: string;
}

/**
 * Tone: raw text, kept per voice (`voiceTones`), placed in the instructions as
 * written. `tags` also sends its `[tags]` as a list to `field` while the
 * control named `when` matches `pattern` (ElevenLabs' suggested audio tags on a
 * v3 speech model).
 */
export interface ToneControl extends ControlBase {
  kind: 'tone';
  tags?: { field: string; when: string; pattern: string };
}
export interface ToggleControl extends ControlBase {
  kind: 'toggle';
  default: boolean;
  /** Sent only when on: the field is not accepted everywhere the engine runs. */
  onlyWhenOn?: true;
}
export interface SliderControl extends ControlBase {
  kind: 'slider';
  default: number;
  min: number;
  max: number;
  step: number;
  /** What each end means, where the number alone does not say. */
  low?: string;
  high?: string;
  /** Shown after the value: `0.95×`. */
  suffix?: string;
  /** Shown instead of the value at the minimum: `Off`. */
  minLabel?: string;
}
export interface ChoiceControl extends ControlBase {
  kind: 'choice';
  default: string;
  options: readonly { id: string; label: string }[];
}
/** A choice from a list the provider's API returns (`VoiceCatalogEntry[list]`). Absent: the provider's default. */
export interface ListControl extends ControlBase {
  kind: 'list';
  list: 'speechModels';
  placeholder: string;
}
export type SoundControl =
  | ToneControl
  | ToggleControl
  | SliderControl
  | ChoiceControl
  | ListControl;

export interface VoiceEngine {
  id: string;
  label: string;
  controls: readonly SoundControl[];
}

const tone: ToneControl = { kind: 'tone', key: 'tone', label: 'Tone' };
const slower = { low: 'Slower', high: 'Faster', suffix: '×' } as const;

export const VoiceAgentProvider = z.enum(['gemini', 'openai', 'elevenlabs', 'local']);
export type VoiceAgentProvider = z.infer<typeof VoiceAgentProvider>;

/**
 * The voice agent engines. Field paths are each provider's own, checked
 * against its API reference on 2026-11-28: Gemini Live's `setup`
 * (`generationConfig.enableAffectiveDialog`, v1beta, Gemini 2.5 Flash Live only), OpenAI Realtime's
 * `session` (`audio.output.speed`, 0.25–1.5), ElevenLabs Agents'
 * `conversation_config` (`tts.model_id`, `tts.suggested_audio_tags` as `{tag}`, `tts.expressive_mode`,
 * `tts.stability`, `tts.similarity_boost`, `tts.speed`, `turn.turn_eagerness`).
 * Each control's `default` is the provider's own default, shown as such and never sent.
 */
export const VOICE_AGENT_ENGINES: Record<VoiceAgentProvider, VoiceEngine> = {
  gemini: {
    id: 'gemini',
    label: 'Gemini',
    controls: [
      tone,
      {
        kind: 'toggle',
        key: 'matchTone',
        label: 'Match my tone',
        default: false,
        onlyWhenOn: true,
        field: 'generationConfig.enableAffectiveDialog',
      },
    ],
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    controls: [
      tone,
      {
        kind: 'slider',
        key: 'speed',
        label: 'Speed',
        default: 1,
        min: 0.25,
        max: 1.5,
        step: 0.05,
        ...slower,
        field: 'audio.output.speed',
      },
    ],
  },
  // The host's own cascade: speech to text, a text model and text to speech, each chosen in
  // `setups.local`. How it sounds is the chosen speech engine's voice and the tone.
  local: { id: 'local', label: 'Local', controls: [tone] },
  elevenlabs: {
    id: 'elevenlabs',
    label: 'ElevenLabs',
    controls: [
      {
        kind: 'list',
        key: 'speechModel',
        label: 'Speech model',
        list: 'speechModels',
        placeholder: 'ElevenLabs default',
        field: 'tts.model_id',
      },
      {
        ...tone,
        tags: { field: 'tts.suggested_audio_tags', when: 'speechModel', pattern: '(^|_)v3(_|$)' },
      },
      {
        kind: 'toggle',
        key: 'expressiveMode',
        label: 'Expressive mode',
        default: true,
        field: 'tts.expressive_mode',
      },
      {
        kind: 'slider',
        key: 'stability',
        label: 'Stability',
        default: 0.5,
        min: 0,
        max: 1,
        step: 0.05,
        low: 'Expressive',
        high: 'Steady',
        field: 'tts.stability',
      },
      {
        kind: 'slider',
        key: 'similarity',
        label: 'Similarity',
        default: 0.8,
        min: 0,
        max: 1,
        step: 0.05,
        field: 'tts.similarity_boost',
      },
      {
        kind: 'slider',
        key: 'speed',
        label: 'Speed',
        default: 1,
        min: 0.7,
        max: 1.2,
        step: 0.05,
        ...slower,
        field: 'tts.speed',
      },
      {
        kind: 'choice',
        key: 'eagerness',
        label: 'Reply eagerness',
        default: 'normal',
        options: [
          { id: 'patient', label: 'Patient' },
          { id: 'normal', label: 'Normal' },
          { id: 'eager', label: 'Eager' },
        ],
        field: 'turn.turn_eagerness',
      },
    ],
  },
};

export const VOICE_AGENT_PROVIDER_LABEL: Record<VoiceAgentProvider, string> = {
  local: VOICE_AGENT_ENGINES.local.label,
  gemini: VOICE_AGENT_ENGINES.gemini.label,
  openai: VOICE_AGENT_ENGINES.openai.label,
  elevenlabs: VOICE_AGENT_ENGINES.elevenlabs.label,
};

/** The stored values of an engine's controls; tone is kept per voice, not here. */
export const SoundValues = z.record(z.string(), z.union([z.number(), z.boolean(), z.string()]));
export type SoundValues = z.infer<typeof SoundValues>;

/** Why `values` do not fit `engine`'s controls, or null. */
export function soundProblem(engine: VoiceEngine, values: SoundValues): string | null {
  for (const [key, value] of Object.entries(values)) {
    const c = engine.controls.find((x) => x.key === key);
    if (!c || c.kind === 'tone') return `${engine.label} has no sound control "${key}"`;
    const bad = `${engine.label} ${c.label}: ${JSON.stringify(value)} is not allowed`;
    if (c.kind === 'toggle' && typeof value !== 'boolean') return bad;
    if (c.kind === 'slider' && (typeof value !== 'number' || value < c.min || value > c.max)) {
      return `${bad} (${c.min}–${c.max})`;
    }
    if (c.kind === 'choice' && !c.options.some((o) => o.id === value)) return bad;
    if (c.kind === 'list' && (typeof value !== 'string' || value === '')) return bad;
  }
  return null;
}

/** Every control's value: the stored one, else its default. A list control with none is absent. */
export function soundValues(engine: VoiceEngine, stored: SoundValues): SoundValues {
  const out: SoundValues = {};
  for (const c of engine.controls) {
    const v = stored[c.key];
    if (v !== undefined) out[c.key] = v;
    else if (c.kind === 'toggle' || c.kind === 'slider' || c.kind === 'choice')
      out[c.key] = c.default;
  }
  return out;
}

/** The `[tags]` written in a tone, each once, in the order written. */
export function audioTagsFromTone(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\[([^\][]+)\]/g)) {
    const tag = m[1]!.trim();
    if (tag !== '' && !out.includes(tag)) out.push(tag);
  }
  return out;
}

function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.');
  let at = target;
  for (const p of parts.slice(0, -1)) {
    const next = at[p];
    if (typeof next !== 'object' || next === null) at[p] = {};
    at = at[p] as Record<string, unknown>;
  }
  at[parts[parts.length - 1]!] = value;
}

/**
 * The provider config a sound sets: each control the user has set, at its
 * field, and the tone's tags where its engine takes them. A control left alone
 * sends nothing, so the provider's own default applies; the `default` a control
 * shows is that provider default. The engine's session merges this into its own
 * config root (`mergeConfig`).
 */
export function soundConfig(
  engine: VoiceEngine,
  stored: SoundValues,
  toneText: string | undefined,
): Record<string, unknown> {
  const values = soundValues(engine, stored);
  const out: Record<string, unknown> = {};
  for (const c of engine.controls) {
    if (c.kind === 'tone') {
      if (!c.tags || toneText === undefined) continue;
      const gate = values[c.tags.when];
      if (typeof gate !== 'string' || !new RegExp(c.tags.pattern).test(gate)) continue;
      const tags = audioTagsFromTone(toneText);
      if (tags.length > 0)
        setPath(
          out,
          c.tags.field,
          tags.map((tag) => ({ tag })),
        );
      continue;
    }
    const v = stored[c.key];
    if (v === undefined || c.field === undefined) continue;
    if (c.kind === 'toggle' && c.onlyWhenOn && v !== true) continue;
    setPath(out, c.field, v);
  }
  return out;
}

/** `extra` merged into `base`, objects merged key by key; `extra` wins. */
export function mergeConfig<T extends object>(base: T, extra: Record<string, unknown>): T {
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(extra)) {
    const b = out[k];
    out[k] =
      typeof b === 'object' &&
      b !== null &&
      !Array.isArray(b) &&
      typeof v === 'object' &&
      v !== null &&
      !Array.isArray(v)
        ? mergeConfig(b as Record<string, unknown>, v as Record<string, unknown>)
        : v;
  }
  return out as T;
}

// --- the account's voice agent setup ---------------------------------------

/** One engine's choices: model and voice from the provider's lists, and its sound. */
export const EngineSetup = z
  .object({
    model: z.string().min(1).optional(),
    voice: z.string().min(1).optional(),
    sound: SoundValues,
  })
  .strict();
export type EngineSetup = z.infer<typeof EngineSetup>;

// --- the Local voice agent (a cascade run by the host) ----------------------

/** The providers whose text models a Local voice agent can run on; each is called with the account's key for that provider. */
// Open: this list grows, and an older reader must not refuse a frame using a new value
// (spec/03 § Forward compatibility).
export const LocalModelProvider = openEnum([
  'openai',
  'gemini',
  'anthropic',
  'groq',
  'claude-subscription',
]);
/** A value this build knows. A decoded one may also be `UnknownEnumValue`. */
export type LocalModelProvider = (typeof LocalModelProvider.options)[number];

/**
 * The provider whose turns run through the account's Claude subscriptions, the way
 * Patch's chats do (account order, limits and switching), not through a key. Its models are
 * `LOCAL_MODELS`' alone, and its usage is counted in tokens, never dollars.
 */
export const SUBSCRIPTION_PROVIDER = 'claude-subscription' satisfies LocalModelProvider;

/** A model the subscription provider runs: which account kinds can serve it is the same question as for a chat. */
export const SUBSCRIPTION_MODEL = 'claude-haiku-5-5';

/** A Local model provider that is called with the account's key for it. */
export type KeyedLocalProvider = Exclude<LocalModelProvider, typeof SUBSCRIPTION_PROVIDER>;

/**
 * A fast, cheap text model with tool calling, and what it costs in US dollars per
 * million tokens. A provider's model list says nothing of speed, tool calling or
 * price, so this table is the one place that names the models suited to a spoken
 * front desk and maps each id to its price (spec/07 § The voice agent). What a
 * host offers is the provider's own live list of text chat models, not this
 * table: a model the provider lists that is not here is offered too, and a call
 * on it costs "unknown" (cost is never guessed).
 */
export interface LocalModel {
  provider: LocalModelProvider;
  id: string;
  label: string;
  /**
   * Reasoning models think for seconds unless told not to; the effort that keeps
   * a spoken turn quick, for the providers that take one. Absent: the model has none.
   * Gemini 3 cannot stop thinking (`none` is refused as an invalid argument); `minimal` is its least.
   */
  reasoningEffort?: 'none' | 'minimal' | 'low';
  /** Absent for a subscription model: its usage is tokens on the subscription, never dollars. */
  usdPerMTok?: { input: number; cachedInput: number; output: number };
}

/**
 * Prices are the providers' published standard rates, read 2026-11-30 (Groq 2026-12-02):
 * - OpenAI: https://developers.openai.com/api/docs/pricing
 * - Gemini: https://ai.google.dev/gemini-api/docs/pricing
 * - Anthropic: https://platform.claude.com/docs/en/about-claude/pricing (Haiku 5.5's
 *   rate is for prompts up to 100,000 tokens; a call's prompt is far smaller)
 * - Groq: https://console.groq.com/docs/models; cached input is the 50% discount of
 *   https://console.groq.com/docs/prompt-caching (gpt-oss models only)
 * Older generations with a current equivalent are not listed, nor is a model whose
 * published price is "contact sales" (Groq's Llama).
 */
export const LOCAL_MODELS: readonly LocalModel[] = [
  {
    provider: 'openai',
    id: 'gpt-6-luna',
    label: 'GPT-6 Luna',
    reasoningEffort: 'none',
    usdPerMTok: { input: 0.1, cachedInput: 0.01, output: 0.5 },
  },
  // No reasoning effort: these run on the provider's default, as they did while unpriced.
  {
    provider: 'openai',
    id: 'gpt-5.4-nano',
    label: 'GPT-5.4 Nano',
    usdPerMTok: { input: 0.2, cachedInput: 0.02, output: 1.25 },
  },
  {
    provider: 'openai',
    id: 'gpt-5.4-mini',
    label: 'GPT-5.4 Mini',
    usdPerMTok: { input: 0.75, cachedInput: 0.075, output: 4.5 },
  },
  {
    provider: 'gemini',
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite',
    reasoningEffort: 'minimal',
    usdPerMTok: { input: 0.3, cachedInput: 0.03, output: 2.5 },
  },
  // Claude thinks by default; `low` effort keeps a spoken turn quick.
  {
    provider: 'anthropic',
    id: 'claude-haiku-5-5',
    label: 'Claude Haiku 5.5',
    reasoningEffort: 'low',
    usdPerMTok: { input: 0.1, cachedInput: 0.01, output: 0.5 },
  },
  {
    provider: 'anthropic',
    id: 'claude-sonnet-5-5',
    label: 'Claude Sonnet 5.5',
    reasoningEffort: 'low',
    usdPerMTok: { input: 2, cachedInput: 0.1, output: 10 },
  },
  // Claude on the account's Claude subscriptions: no price, tokens only. The subscription
  // has no model list to read, so every current Claude model is named here.
  {
    provider: 'claude-subscription',
    id: 'claude-haiku-5-5',
    label: 'Claude Haiku 5.5',
    reasoningEffort: 'low',
  },
  {
    provider: 'claude-subscription',
    id: 'claude-sonnet-5-5',
    label: 'Claude Sonnet 5.5',
    reasoningEffort: 'low',
  },
  {
    provider: 'claude-subscription',
    id: 'claude-opus-5-5',
    label: 'Claude Opus 5.5',
    reasoningEffort: 'low',
  },
  {
    provider: 'claude-subscription',
    id: 'claude-fable-5-2',
    label: 'Claude Fable 5.2',
    reasoningEffort: 'low',
  },
  // Groq's hosted open models answer in a fraction of a second.
  {
    provider: 'groq',
    id: 'openai/gpt-oss-20b',
    label: 'GPT-OSS 20B (Groq)',
    reasoningEffort: 'low',
    usdPerMTok: { input: 0.17, cachedInput: 0.085, output: 0.36 },
  },
  {
    provider: 'groq',
    id: 'openai/gpt-oss-120b',
    label: 'GPT-OSS 120B (Groq)',
    reasoningEffort: 'low',
    usdPerMTok: { input: 0.33, cachedInput: 0.165, output: 0.71 },
  },
];

/** The Local voice agent's own choices: what hears, what thinks and what speaks. */
export const LocalSetup = z
  .object({
    /** Speech to text: any of the host's engines (`SpeechToTextEngine`). */
    stt: z.object({ engine: SpeechToTextEngine }).strict(),
    /** The text model: its provider and the id its provider lists. */
    model: z.object({ provider: LocalModelProvider, id: z.string().min(1) }).strict(),
    /** Text to speech: the host's engine (`TtsBackendId`) and a voice from its list; absent: the engine's own default. */
    tts: z.object({ backend: TtsBackendId, voice: z.string().min(1).optional() }).strict(),
    /** The engine's sound controls: tone only, kept per voice (`voiceTones`). */
    sound: SoundValues,
  })
  .strict();
export type LocalSetup = z.infer<typeof LocalSetup>;

/** The price table's entry for the model `setup` names, or null when {@link LOCAL_MODELS} has none (the model runs; its cost is unknown). */
export function localModelOf(setup: LocalSetup): LocalModel | null {
  return (
    LOCAL_MODELS.find((m) => m.provider === setup.model.provider && m.id === setup.model.id) ?? null
  );
}

/**
 * The account's one voice agent setup: the provider, and each provider's own
 * setup, so switching provider and back finds it as it was.
 */
export const VoiceAgentSetting = z
  .object({
    provider: VoiceAgentProvider,
    setups: z
      .object({
        gemini: EngineSetup,
        openai: EngineSetup,
        elevenlabs: EngineSetup,
        local: LocalSetup,
      })
      .strict(),
  })
  .strict()
  .superRefine((agent, ctx) => {
    for (const p of VoiceAgentProvider.options) {
      const problem = soundProblem(VOICE_AGENT_ENGINES[p], agent.setups[p].sound);
      if (problem) ctx.addIssue({ code: 'custom', path: ['setups', p, 'sound'], message: problem });
    }
  });
export type VoiceAgentSetting = z.infer<typeof VoiceAgentSetting>;

/**
 * The out-of-the-box setup: each provider's documented realtime model at the
 * time of writing, so a first call works with nothing chosen. Sound is each
 * control's default (calm: see the descriptions above).
 */
export const DEFAULT_VOICE_AGENT: VoiceAgentSetting = {
  provider: 'gemini',
  setups: {
    gemini: { model: 'models/gemini-2.5-flash-native-audio-preview-12-2025', sound: {} },
    openai: { model: 'gpt-realtime-2.1-mini', voice: 'marin', sound: {} },
    elevenlabs: { model: 'claude-haiku-4-5', sound: {} },
    local: {
      stt: { engine: 'groq' },
      model: { provider: 'openai', id: 'gpt-6-luna' },
      tts: { backend: 'kokoro' },
      sound: {},
    },
  },
};

/** The provider ids whose model and voice come from the provider's own lists. */
export type HostedVoiceAgentProvider = Exclude<VoiceAgentProvider, 'local'>;

/** The Local setup when the account's voice agent is Local, else null. */
export function localAgent(agent: VoiceAgentSetting): LocalSetup | null {
  return agent.provider === 'local' ? agent.setups.local : null;
}

/** The provider and its setup when the account's voice agent is a hosted one, else null. */
export function hostedAgent(
  agent: VoiceAgentSetting,
): { provider: HostedVoiceAgentProvider; setup: EngineSetup } | null {
  return agent.provider === 'local'
    ? null
    : { provider: agent.provider, setup: agent.setups[agent.provider] };
}

/**
 * The voice a call speaks in when the setup names none, for the providers whose
 * voice is chosen by name. Named here so the host sends it and Settings shows it:
 * the voice in use is always one that can be read. ElevenLabs has none: with no
 * voice chosen the agent speaks in the voice it is configured with.
 */
export const DEFAULT_CALL_VOICE: Readonly<Partial<Record<VoiceAgentProvider, string>>> = {
  gemini: 'Puck',
  openai: 'marin',
};

/** The voice a provider's setup speaks in: its own or the provider's default; for Local the text to speech engine's. */
export function setupVoice(agent: VoiceAgentSetting): string | undefined {
  return agent.provider === 'local'
    ? agent.setups.local.tts.voice
    : (agent.setups[agent.provider].voice ?? DEFAULT_CALL_VOICE[agent.provider]);
}

/** A provider's voices as Settings lists them, the default one marked. */
export function voiceChoices<T extends { id: string; label: string }>(
  provider: VoiceAgentProvider,
  items: T[],
): T[] {
  return items.map((i) =>
    i.id === DEFAULT_CALL_VOICE[provider] ? { ...i, label: `${i.label} (default)` } : i,
  );
}

/**
 * The voice a Local call's text to speech speaks in when none is chosen: the
 * first voice its engine lists. Named here so the host speaks it and Settings
 * shows it as "<voice> (default)": the voice in use is always one that can be read.
 */
export function defaultTtsVoice<T extends { id: string }>(voices: readonly T[]): T | undefined {
  return voices[0];
}

/** A Local engine's voices as Settings lists them, the default one marked. */
export function ttsVoiceChoices<T extends { id: string; label: string }>(items: T[]): T[] {
  const first = defaultTtsVoice(items);
  return items.map((i) => (i === first ? { ...i, label: `${i.label} (default)` } : i));
}

/** Tone texts by voice, `<engine>:<voice id>` → raw text (`voiceTones`). */
export const VoiceTones = z.record(z.string().min(1), z.string().max(2000));
export type VoiceTones = z.infer<typeof VoiceTones>;

/** Where a voice's tone is kept: tone is per voice. */
export function voiceToneKey(engine: string, voice: string): string {
  return `${engine}:${voice}`;
}

/** A voice's tone, or undefined when it has none worth sending. */
export function toneFor(
  tones: VoiceTones,
  engine: string,
  voice: string | undefined,
): string | undefined {
  if (voice === undefined) return undefined;
  const text = tones[voiceToneKey(engine, voice)];
  return text !== undefined && text.trim() !== '' ? text : undefined;
}
