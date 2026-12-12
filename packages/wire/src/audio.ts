// Audio WSS frames (group 13).
//
// The host hosts a separate WS endpoint at `wss://daemon:3003/audio/<sessionId>`.
// Surfaces (web / desktop / mobile) and — via the patch server proxy — the
// voice device firmware open one WS per voice session, exchange a control
// `audio.session_start` frame, then stream PCM16 mono.
//
// PCM frames are sent as **binary** WS frames (raw little-endian 16-bit PCM,
// 16 kHz mic / 24 kHz TTS); the events in this module are the JSON control
// envelope. Keeping them in a subpath (`@patch/wire/audio`) avoids bloating
// the surface-facing wire union — only the host-side audio server and the
// surface voice modules import this file.

import { z } from 'zod';
import { openEnum, type Open } from './openEnum.js';
import {
  LOCAL_MODELS,
  LocalModelProvider,
  SUBSCRIPTION_PROVIDER,
  type VoiceAgentSetting,
} from './voiceEngines.js';
import type { ProviderKeyId } from './provider-keys.js';
import type { HostTtsVoices } from './tts.js';
import { LimitedProvider } from './providerLimit.js';
import { MAX_VIDEO_FRAME_BASE64, VideoSource } from './voiceVideo.js';
import { DEFAULT_SPEECH_TO_TEXT, type SpeechToTextEngine } from './speechToTextEngine.js';

// --- session lifecycle -----------------------------------------------------

/**
 * `announcement`: an `auto-notify` interrupt spoken on a surface not in a
 * call (spec/07 § Speaking with no session open) — the host reads the text
 * aloud with its own speech engine; no microphone, no voice agent, no call.
 */
export const AudioSessionRole = z.enum([
  'voice-note',
  'voice-call',
  'voice-device-conv',
  'announcement',
]);
export type AudioSessionRole = z.infer<typeof AudioSessionRole>;

/**
 * Audio-plane surface kind. Adds `'device'` to {@link VoiceAppSurfaceKind} —
 * the voice device firmware terminates control + audio WSS via the host
 * and identifies itself as `'device'` in the session_start frame. Kept
 * separate from `VoiceAppSurfaceKind` so the surface-app `chat.input.source`
 * discriminator (which only ever originates from web/desktop/mobile) is
 * unchanged.
 */
export const AudioSurfaceKind = z.enum(['web', 'desktop', 'mobile', 'device']);
export type AudioSurfaceKind = z.infer<typeof AudioSurfaceKind>;

/**
 * The surfaces that open a voice agent provider's session themselves (spec/07 §
 * Direct provider sessions); every other surface is relayed by the host. Phase 1
 * is the browser and the desktop app, on OpenAI.
 */
export const DIRECT_PROVIDER_SURFACES: readonly AudioSurfaceKind[] = ['web', 'desktop'];

/**
 * Mode of a sustained session (spec/07 § Session modes). Both hold the mic open
 * for the session's whole length and differ only in what an utterance means:
 *   call        — every utterance is a turn. The phone call.
 *   hands-free  — the line left open for plastering a wall or a long drive. It
 *                 never ends itself on silence, and only an ADDRESSED utterance
 *                 is a turn, so a room full of other people's talk isn't one.
 * Replies are spoken in both. Absent on a voice note or a device session, which
 * have no such policy.
 */
export const AudioSessionMode = z.enum(['call', 'hands-free']);
export type AudioSessionMode = z.infer<typeof AudioSessionMode>;

/** True when the mode only takes utterances addressed to Patch. */
export function modeRequiresAddress(mode: AudioSessionMode): boolean {
  return mode === 'hands-free';
}

/** Address word an address-gated session listens for when the account sets none. */
export const DEFAULT_ADDRESS_WORD = 'patch';

/**
 * The follow-up window choices, in seconds (spec/07 § Session modes). 0 is off:
 * only the address word makes an utterance a turn.
 */
export const HANDS_FREE_FOLLOW_UP_CHOICES = [0, 10, 30, 60] as const;
export const HandsFreeFollowUpSeconds = z.union([
  z.literal(0),
  z.literal(10),
  z.literal(30),
  z.literal(60),
]);
export type HandsFreeFollowUpSeconds = z.infer<typeof HandsFreeFollowUpSeconds>;

/**
 * Whether an utterance heard in an address-gated session was addressed to Patch,
 * and so becomes a user turn rather than being discarded (spec/07 § Session
 * modes).
 *
 * The rule is the address word: open with it — optionally behind a greeting
 * ("hey patch", "ok patch") and with any punctuation after it. When the account
 * has turned on a follow-up window (`followUpMs` above 0), speech within that
 * long of Patch finishing speaking counts too. `msSinceSpoke` is undefined when
 * it has not spoken in this session yet.
 */
export function isAddressed(
  text: string,
  addressWord: string,
  msSinceSpoke: number | undefined,
  followUpMs = 0,
): boolean {
  if (followUpMs > 0 && msSinceSpoke !== undefined && msSinceSpoke <= followUpMs) return true;
  const word = addressWord.trim().toLowerCase();
  if (word === '') return false;
  const spoken = text
    .trim()
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+/u, '');
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (
    new RegExp(`^(?:(?:hey|hi|hello|ok|okay|yo)\\b[^\\p{L}\\p{N}]*)?${escaped}\\b`, 'u').test(
      spoken,
    )
  )
    return true;
  // STT regularly mishears the address word by one consonant ("Patch" →
  // "Hatch"/"Catch"), and an exact match then drops a deliberately addressed
  // utterance — the user watches their words appear greyed and gets silence
  // (caught live by scripts/electron-ear-live.mjs, 2026-08-25). So the leading
  // word (behind the same optional greeting) also addresses the session when it
  // is within edit distance 1 of the address word. Only for address words of
  // 4+ characters, where a 1-char slip still leaves the word unmistakable.
  if (word.length < 4) return false;
  const m = /^(?:(?:hey|hi|hello|ok|okay|yo)\b[^\p{L}\p{N}]+)?([\p{L}\p{N}]+)/u.exec(spoken);
  const first = m?.[1];
  if (first === undefined || Math.abs(first.length - word.length) > 1) return false;
  return editDistanceAtMost1(first, word);
}

/** True when `a` and `b` are within Levenshtein distance 1. */
function editDistanceAtMost1(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (long.length - short.length > 1) return false;
  if (short.length === long.length) {
    let diff = 0;
    for (let i = 0; i < short.length; i++) if (short[i] !== long[i]) diff++;
    return diff <= 1;
  }
  // Lengths differ by one: allow a single insertion.
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < short.length && j < long.length) {
    if (short[i] === long[j]) {
      i++;
      j++;
    } else if (skipped) {
      return false;
    } else {
      skipped = true;
      j++;
    }
  }
  return true;
}

// --- voice config (spec/07) -------------------------------------------------
//
// The zod schema is `VoiceConfigSetting` in events.ts; this module holds the
// plain TS types and the one place that decides which surface an incoming
// session is and which backend it runs on.

export const VoiceBackend = z.enum(['local', 'cascade', 'gemini', 'openai', 'elevenlabs']);
export type VoiceBackend = z.infer<typeof VoiceBackend>;

/**
 * Where dictation's words come from (spec/07 § Dictation engines), named by
 * where the work happens: `device` — the phone's own speech recogniser, on the
 * phone; `deepgram` / `elevenlabs` — streamed to Deepgram or ElevenLabs Scribe
 * as it is spoken; `groq` — Groq's hosted Whisper (large v3 turbo), which is
 * request/response rather than streaming, so it re-reads the recording so far
 * for the live words and the whole clip once it ends, like `whisper` does;
 * `host` — streamed to a streaming speech model on the host,
 * each finished phrase then read once by the host's accurate transcriber;
 * `whisper` — the host's Whisper, which re-reads the recording so far for the
 * live words and the whole clip once it ends. A computer (web/desktop) can
 * also pick `local` — Parakeet run in the desktop app on that computer, never
 * on the host; the host refuses a session that asks for it.
 */
// Open: this list grows, and an older reader must not refuse a frame using a new value
// (spec/03 § Forward compatibility).
export const PhoneDictationEngine = openEnum(
  ['device', 'deepgram', 'elevenlabs', 'groq', 'host', 'whisper'],
  { refuse: ['local', 'parakeet'] },
);
/** A value this build knows. A decoded one may also be `UnknownEnumValue`. */
export type PhoneDictationEngine = (typeof PhoneDictationEngine.options)[number];
/** A computer has no recogniser of its own, only the one the desktop app carries (`local`). */
// Open: this list grows, and an older reader must not refuse a frame using a new value
// (spec/03 § Forward compatibility).
export const ComputerDictationEngine = openEnum(
  ['deepgram', 'elevenlabs', 'groq', 'host', 'whisper', 'local'],
  { refuse: ['device'] },
);
/** A value this build knows. A decoded one may also be `UnknownEnumValue`. */
export type ComputerDictationEngine = (typeof ComputerDictationEngine.options)[number];
export type DictationEngine = PhoneDictationEngine | ComputerDictationEngine;

/**
 * The dictation setting: an engine for the phone app, an engine for web and
 * desktop, and whether Whisper tidies up a live engine's words — each finished
 * phrase read again and swapped in place as dictation goes on.
 */
export interface DictationConfig {
  /** Open: set on a newer build, it can name an engine this one does not know. */
  phone: Open<PhoneDictationEngine>;
  computer: Open<ComputerDictationEngine>;
  tidy: boolean;
}

/**
 * Reads a dictation setting saved before the phone and computer had engines of
 * their own (`{ backend, phone?, tidy? }`). `deepgram` stays Deepgram, the
 * phone recogniser switch becomes the phone's `device` engine, and the retired
 * hosted transcribers (`gemini`, `openai`) become the host's Whisper.
 */
export function upgradeDictationSetting(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || !('backend' in raw)) return raw;
  const old = raw as { backend?: unknown; phone?: unknown; tidy?: unknown };
  const deepgram = old.backend === 'deepgram';
  return {
    phone: old.phone === true ? 'device' : deepgram ? 'deepgram' : 'whisper',
    computer: deepgram ? 'deepgram' : 'whisper',
    tidy: old.tidy === true,
  };
}

export const DictationSetting = z.preprocess(
  upgradeDictationSetting,
  z
    .object({ phone: PhoneDictationEngine, computer: ComputerDictationEngine, tidy: z.boolean() })
    .strict(),
);

/** Any dictation engine, for a device's own choice (`deviceDictation`). */
// Open: this list grows, and an older reader must not refuse a frame using a new value
// (spec/03 § Forward compatibility).
export const DictationEngineSchema = openEnum([
  'device',
  'deepgram',
  'elevenlabs',
  'groq',
  'host',
  'whisper',
  'local',
]);

/**
 * Whether tidy-up applies to a dictation engine (spec/07 § Dictation engines):
 * the two live engines, whose words are the transcript until the speaker
 * pauses and the phrase just finished is read again with the speech-to-text
 * engine. The others read the whole clip once, or (ElevenLabs) say tidy-up does
 * not apply.
 */
export function tidyApplies(engine: Open<DictationEngine>): boolean {
  return engine === 'deepgram' || engine === 'device';
}

/**
 * Whether a dictation engine transcribes live, word by word, as the user
 * speaks (spec/07 § Dictation engines). Settings marks these with a Live chip.
 * The others read the recording once the dictation ends, and show nothing
 * while it runs: re-reading a growing recording only ever looked live in
 * lumps. Live: the phone's own recogniser, Deepgram and ElevenLabs Scribe
 * (streaming sockets), and Parakeet's streaming model on the host or in the
 * desktop app. Not live: Groq and the host's Whisper.
 */
export function dictationIsLive(engine: Open<DictationEngine>): boolean {
  return (
    engine === 'device' ||
    engine === 'deepgram' ||
    engine === 'elevenlabs' ||
    engine === 'host' ||
    engine === 'local'
  );
}

/**
 * Engines a device of this kind can run: the phone's recogniser only on a
 * phone, Parakeet only in the desktop app (a browser cannot carry it).
 */
export function dictationEnginesFor(surfaceKind: AudioSurfaceKind): readonly DictationEngine[] {
  if (surfaceKind === 'mobile') return PhoneDictationEngine.options;
  if (surfaceKind === 'desktop') return ComputerDictationEngine.options;
  return ComputerDictationEngine.options.filter((e) => e !== 'local');
}

/**
 * The engine a dictation runs on. Each device picks its own (`deviceDictation`,
 * by surface id); a device that has not picked one yet runs on the engine set
 * for its kind in `voiceConfig.dictation`, which is also what Settings shows
 * for it. A choice the device cannot run is refused, never swapped.
 */
export function dictationEngineFor(
  dictation: DictationConfig,
  surfaceKind: AudioSurfaceKind,
  own?: {
    surfaceId?: string | undefined;
    deviceDictation?: Record<string, Open<DictationEngine>> | undefined;
  },
): DictationEngine {
  const own_ = own?.surfaceId !== undefined ? own.deviceDictation?.[own.surfaceId] : undefined;
  const setting = surfaceKind === 'mobile' ? dictation.phone : dictation.computer;
  const engine = own_ ?? setting;
  if (!DictationEngineSchema.isKnown(engine)) {
    throw new Error(
      `The dictation engine ${engine} was set on a newer version of Patch, and this one does not know it. Update it to use that engine.`,
    );
  }
  const chosen = own_ !== undefined ? engine : undefined;
  if (chosen !== undefined) {
    if (!dictationEnginesFor(surfaceKind).includes(chosen)) {
      throw new Error(
        `This device's dictation engine (${chosen}) does not run on a ${surfaceKind === 'mobile' ? 'phone' : surfaceKind === 'desktop' ? 'computer' : 'browser'}. Pick another in Settings → Dictation.`,
      );
    }
    return chosen;
  }
  return engine;
}

/**
 * Who does the work on a hosted voice (spec/07 § The fast voice and the chat's
 * agent): `auto` — the voice answers what it can and hands the rest to the
 * chat's agent; `always` — the voice only speaks, every request goes to the
 * agent; `never` — the voice answers everything itself and has no hand-off.
 * Meaningless on `local`, where every utterance is the agent's turn.
 */
export const VoiceHandoff = z.enum(['auto', 'always', 'never']);
export type VoiceHandoff = z.infer<typeof VoiceHandoff>;

/**
 * Who transcribes a meeting (spec/07): `local` — Parakeet on the computer
 * running the meeting; `elevenlabs`, `deepgram` (Nova-3) and `assemblyai`
 * (Universal) — a paid hosted engine, each with its own speaker separation.
 * Chosen explicitly and never a fallback: a missing key fails the clip.
 */
export const MeetingEngine = z.enum(['local', 'elevenlabs', 'deepgram', 'assemblyai']);
export type MeetingEngine = z.infer<typeof MeetingEngine>;

/**
 * How a call started from an app's call button is answered (spec/07 § Two
 * kinds of call): `proxy` — the voice agent talks with the user and hands work
 * to the chat's agent; `direct` — the user's speech is the chat agent's turn and
 * its replies are read aloud. One account setting, read by every call button.
 */
export const CallMode = z.enum(['proxy', 'direct']);
export type CallMode = z.infer<typeof CallMode>;
export const DEFAULT_CALL_MODE: CallMode = 'proxy';

export interface VoiceConfig {
  /** Open: set on a newer build, it can name an engine this one does not know. */
  speechToText: Open<SpeechToTextEngine>;
  dictation: DictationConfig;
  meeting: MeetingEngine;
}

export const DEFAULT_VOICE_CONFIG: VoiceConfig = {
  speechToText: DEFAULT_SPEECH_TO_TEXT,
  dictation: { phone: 'device', computer: 'whisper', tidy: false },
  meeting: 'local',
};

// --- the voice agent (spec/07 § The voice agent) ---------------------------
//
// What each engine offers is described once, in voiceEngines.ts, and that one
// description drives Settings on every surface and the host's provider config.
export * from './voiceEngines.js';
export * from './voicePrices.js';
export * from './speechToTextEngine.js';

/**
 * The providers a host reads lists from for Settings → Voice calls: the voice
 * agent providers, Groq (speech to text for a direct call) and Anthropic, which
 * the Local voice agent's text models come from.
 */
// Open: this list grows, and an older reader must not refuse a frame using a new value
// (spec/03 § Forward compatibility).
export const CatalogProvider = openEnum(['gemini', 'openai', 'elevenlabs', 'groq', 'anthropic']);
/** A value this build knows. A decoded one may also be `UnknownEnumValue`. */
export type CatalogProvider = (typeof CatalogProvider.options)[number];
export const CATALOG_PROVIDER_LABEL: Record<CatalogProvider, string> = {
  gemini: 'Gemini',
  openai: 'OpenAI',
  elevenlabs: 'ElevenLabs',
  groq: 'Groq',
  anthropic: 'Anthropic',
};

/**
 * What a host read from a provider's API for Settings → Voice calls: its
 * realtime models and voices (the voice agent), its text to speech models and
 * voices and its speech to text models (direct calls). `error` says why a read
 * failed; the lists are then absent. A list the provider's API does not offer
 * (Gemini's and OpenAI's voices, ElevenLabs' Scribe models) is the one its
 * documentation names.
 */
const CatalogItem = z.object({ id: z.string().min(1), label: z.string() });
export type CatalogItem = z.infer<typeof CatalogItem>;
const UnavailableItem = CatalogItem.extend({ reason: z.string().min(1) });
export type UnavailableItem = z.infer<typeof UnavailableItem>;
export const VoiceCatalogEntry = z.object({
  models: z.array(CatalogItem).optional(),
  voices: z.array(CatalogItem).optional(),
  /**
   * Text to speech models (ElevenLabs, OpenAI). ElevenLabs' are only those its live speech
   * stream (what a call speaks through) accepted when the host opened it with them.
   */
  speechModels: z.array(CatalogItem).optional(),
  /** Speech models the provider lists that its live speech stream refused, each with its reason. */
  unavailableSpeechModels: z.array(UnavailableItem).optional(),
  /** Text to speech voices where they are not `voices` (OpenAI's speech voices). */
  speechVoices: z.array(CatalogItem).optional(),
  /** Speech to text models (Groq, ElevenLabs). */
  transcriptionModels: z.array(CatalogItem).optional(),
  /**
   * The text chat models the provider's own list returned for the Local voice agent (OpenAI, Gemini,
   * Anthropic, Groq) that answered a test request as a call makes it; embeddings, speech, image,
   * moderation and realtime-audio models are left out.
   */
  localModels: z.array(CatalogItem).optional(),
  /** Models the provider lists that refused that test request for good (retired, closed to this account, not on its plan), each with the provider's reason. */
  unavailableLocalModels: z.array(UnavailableItem).optional(),
  error: z.string().optional(),
  /** Epoch ms of the read. */
  at: z.number().int().nonnegative(),
});
export type VoiceCatalogEntry = z.infer<typeof VoiceCatalogEntry>;
export const VoiceCatalog = z.object({
  gemini: VoiceCatalogEntry.optional(),
  openai: VoiceCatalogEntry.optional(),
  elevenlabs: VoiceCatalogEntry.optional(),
  groq: VoiceCatalogEntry.optional(),
  anthropic: VoiceCatalogEntry.optional(),
});
export type VoiceCatalog = z.infer<typeof VoiceCatalog>;

/** What Settings shows for a provider's lists. */
export type VoiceCatalogView =
  | { state: 'ready'; entry: VoiceCatalogEntry; hostName: string }
  | { state: 'loading' }
  | { state: 'failed'; message: string }
  | { state: 'no-key' };

/**
 * The ElevenLabs models Settings offers for a use (spec/07 § Speech engines for everything
 * outside a call): `call` only those the live speech stream accepted; `speech` (outside a
 * call: alerts, read-aloud) every model ElevenLabs lists. One copy for web and mobile.
 */
export function elevenLabsModelChoices(
  entry: VoiceCatalogEntry,
  use: 'call' | 'speech',
): CatalogItem[] {
  const call = entry.speechModels ?? [];
  if (use === 'call') return call;
  return [
    ...call,
    ...(entry.unavailableSpeechModels ?? []).map(({ id, label }) => ({ id, label })),
  ].sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * The read Settings → Voice calls lists a provider's models and voices from:
 * the freshest successful read any host has made, online hosts first. With
 * none, the failure says why; a host with the key that has not read yet is
 * loading; no host with the key says so rather than showing an empty list.
 */
export interface CatalogHost {
  hostName: string;
  online: boolean;
  voiceCatalog?: VoiceCatalog | undefined;
  /** What the host read of each text to speech engine's voices (`host.ttsVoices`). */
  ttsVoices?: HostTtsVoices | undefined;
}

/** What Settings says when Anthropic refuses an organisation-level key for want of a workspace. */
export const ANTHROPIC_NEEDS_WORKSPACE =
  'the key belongs to the whole Anthropic organisation, so it needs a workspace. Choose one in Settings → Connected services → Anthropic.';

export function voiceCatalogView(
  provider: CatalogProvider,
  hosts: ReadonlyArray<CatalogHost>,
  accountKeys: VoiceKeys,
): VoiceCatalogView {
  const reads = hosts
    .flatMap((h) => {
      const entry = h.voiceCatalog?.[provider];
      return entry ? [{ h, entry }] : [];
    })
    .sort((a, b) => Number(b.h.online) - Number(a.h.online) || b.entry.at - a.entry.at);
  const ok = reads.find((r) => r.entry.error === undefined);
  if (ok) return { state: 'ready', entry: ok.entry, hostName: ok.h.hostName };
  const failed = reads[0];
  if (failed) {
    // An organisation-level Anthropic key with no workspace chosen: say what to do, not the 400.
    if (provider === 'anthropic' && /anthropic-workspace-id/.test(failed.entry.error ?? '')) {
      return { state: 'failed', message: ANTHROPIC_NEEDS_WORKSPACE };
    }
    return { state: 'failed', message: `${failed.h.hostName}: ${failed.entry.error}` };
  }
  if (accountKeys[provider] === true) return { state: 'loading' };
  return { state: 'no-key' };
}

/**
 * One model in the Local voice agent's picker. `unavailable` is set only on the
 * stored choice, when a provider's read no longer lists it or its test request
 * was refused: why it cannot run a call.
 */
export interface LocalModelChoice {
  provider: LocalModelProvider;
  id: string;
  label: string;
  unavailable?: string;
}

/**
 * One provider in the Thinking model picker. With a key it holds its models:
 * `recommended` (the ones `LOCAL_MODELS` names, and the stored choice) and the
 * `rest` of the provider's own list. Without one it has none, and the picker
 * shows a single row sending the user to Connected services.
 */
export interface LocalModelGroup {
  provider: LocalModelProvider;
  label: string;
  /** Holds what the provider needs: the account's key, or for the subscription group a signed-in Claude account. */
  keyed: boolean;
  /** What a group that is not `keyed` offers instead: the row's text and the Settings page it opens. */
  setup: { text: string; page: 'services' | 'providers' };
  /** A short note under the group's name, or null. */
  note: string | null;
  recommended: LocalModelChoice[];
  rest: LocalModelChoice[];
}

/** What a model is called: its name in `LOCAL_MODELS` when it has one, else the provider's own name for it. */
export function localModelLabel(provider: LocalModelProvider, id: string, listed?: string): string {
  return LOCAL_MODELS.find((m) => m.provider === provider && m.id === id)?.label ?? listed ?? id;
}

/** The row text for a provider the account holds no key for. */
export function addKeyRowText(provider: CatalogProvider): string {
  const name = CATALOG_PROVIDER_LABEL[provider];
  return `Add ${/^[AEIOU]/i.test(name) ? 'an' : 'a'} ${name} key in Connected services`;
}

/**
 * The row titles of Settings → Voice calls, one set for every path (a direct
 * call, the Local voice agent) and every surface (spec/14 § Voice).
 */
export const CALL_ROW = {
  speechToText: 'Speech to text',
  agent: 'Agent',
  thinkingModel: 'Thinking model',
  textToSpeech: 'Text to speech',
  model: 'Model',
  voice: 'Voice',
} as const;

/** What the Agent row reads on a direct call: its model is set per chat. */
export const CHATS_OWN_AGENT = "The chat's own agent";

/**
 * The Thinking model choices Settings offers the Local voice agent, one group
 * per provider in the order of `LocalModelProvider.options`. A provider the
 * account holds a key for lists every text chat model its own list returned,
 * sorted by name, the ones `LOCAL_MODELS` recommends apart from the rest; one
 * it holds no key for is a group with no models, so it shows as something
 * Settings can do rather than being absent. A provider whose list is loading
 * or failed contributes no model and says why in `notes`. The model already
 * chosen stays listed (marked `unavailable`, with the reason in `notes`, when a
 * read that succeeded no longer lists it or its test request was refused), so a
 * retired or closed model shows as the choice that needs attention, never as a
 * silent switch.
 */
export function localModelGroups(
  hosts: ReadonlyArray<CatalogHost>,
  accountKeys: VoiceKeys,
  /** Open: chosen on a newer build, its provider may be one this build does not list. */
  chosen: { provider: Open<LocalModelProvider>; id: string },
  /** The account holds a signed-in Claude subscription (Settings → Providers). */
  claudeSubscription: boolean,
): { groups: LocalModelGroup[]; notes: string[] } {
  const groups: LocalModelGroup[] = [];
  const notes: string[] = [];
  for (const provider of LocalModelProvider.options) {
    if (provider === SUBSCRIPTION_PROVIDER) {
      // Its models are the table's own: nothing to read from a provider.
      const models: LocalModelChoice[] = LOCAL_MODELS.filter((m) => m.provider === provider).map(
        (m) => ({ provider, id: m.id, label: m.label }),
      );
      if (chosen.provider === provider && !models.some((m) => m.id === chosen.id)) {
        const why = 'Not offered on the Claude subscription';
        models.push({ provider, id: chosen.id, label: chosen.id, unavailable: why });
        notes.push(unavailableNote(chosen.id, why));
      }
      groups.push({
        provider,
        label: SUBSCRIPTION_GROUP_LABEL,
        keyed: claudeSubscription,
        setup: { text: 'Sign in a Claude account in Providers', page: 'providers' },
        note: SUBSCRIPTION_GROUP_NOTE,
        recommended: models,
        rest: [],
      });
      continue;
    }
    let models: LocalModelChoice[] = [];
    const view = voiceCatalogView(provider, hosts, accountKeys);
    const name = CATALOG_PROVIDER_LABEL[provider];
    const keyed = accountKeys[provider] === true;
    if (keyed) {
      if (view.state === 'failed') notes.push(`Could not read ${name}'s models: ${view.message}`);
      else if (view.state === 'loading') notes.push(`Loading ${name}'s models…`);
      else if (view.state === 'ready') {
        const isChosen = (id: string): boolean => chosen.provider === provider && chosen.id === id;
        const ids = new Set((view.entry.localModels ?? []).map((m) => m.id));
        for (const m of view.entry.localModels ?? []) {
          // A dated snapshot is its alias, which the list also holds, unless it is the stored choice.
          const alias = snapshotAlias(m.id);
          if (alias !== null && ids.has(alias) && !isChosen(m.id)) continue;
          models.push({
            provider,
            id: m.id,
            label: localModelLabel(provider, m.id, m.label),
          });
        }
        models = models.filter((m, i) => models.findIndex((x) => x.id === m.id) === i);
      }
    }
    if (chosen.provider === provider && !models.some((m) => m.id === chosen.id)) {
      const closed =
        view.state === 'ready'
          ? view.entry.unavailableLocalModels?.find((m) => m.id === chosen.id)
          : undefined;
      const refused =
        view.state === 'ready' ? (closed?.reason ?? `${name} no longer lists it`) : undefined;
      const label = localModelLabel(provider, chosen.id, closed?.label);
      models.push({
        provider,
        id: chosen.id,
        label,
        ...(refused !== undefined ? { unavailable: refused } : {}),
      });
      if (refused !== undefined) notes.push(unavailableNote(label, refused));
    }
    models.sort((a, b) => a.label.localeCompare(b.label));
    const recommends = (m: LocalModelChoice): boolean =>
      (chosen.provider === provider && chosen.id === m.id) ||
      LOCAL_MODELS.some((l) => l.provider === provider && l.id === m.id);
    groups.push({
      provider,
      label: name,
      keyed,
      setup: { text: addKeyRowText(provider), page: 'services' },
      note: null,
      recommended: models.filter(recommends),
      rest: models.filter((m) => !recommends(m)),
    });
  }
  return { groups, notes };
}

/** What Settings says under the Thinking model picker when the saved model cannot run a call. */
export function unavailableNote(label: string, reason: string): string {
  return `${CALL_ROW.thinkingModel} ${label} is unavailable, so calls will fail until you choose another: ${reason}`;
}

/** Every reply starts a Claude Code query: about twice as long to first audio as an API model (docs/voice-bench.md). */
export const SUBSCRIPTION_GROUP_NOTE = 'Slower to start';

/** The Thinking model group for the account's Claude subscriptions. */
export const SUBSCRIPTION_GROUP_LABEL = 'Claude (subscription)';

/** `gpt-5.4-nano-2026-03-17` → `gpt-5.4-nano`, `claude-x-20250929` → `claude-x`; null when the id is not a dated snapshot. */
export function snapshotAlias(id: string): string | null {
  const m = /^(.+?)-(?:\d{4}-\d{2}-\d{2}|\d{2}-\d{4}|\d{8})$/.exec(id);
  return m ? m[1]! : null;
}

/** A picker option: models carry their provider as `group` so a dropdown can sectionise them. */
export interface GroupedCatalogItem extends CatalogItem {
  group?: string;
}

/** What a voice session is (spec/07): dictation, a voice device, a call in either mode, or a spoken alert. */
export type VoiceSurface = 'dictation' | 'device' | 'hands-free' | 'call' | 'announcement';

/**
 * Which of the four surfaces a session belongs to, from the signals already
 * on `audio.session_start`. A voice NOTE and composer DICTATION share
 * `role: 'voice-note'` on the wire (they differ only in how the session ends
 * — committed vs. cancelled, spec/07 § Voice-input modes) and are mechanically
 * identical for config purposes: STT only, no agent turn to front, so both
 * are `'dictation'` here. A physical device is always `'device'`, regardless
 * of whether this particular session is its wake-triggered conversation or an
 * accepted ring — spec/16 treats the device as one surface, not two. Anything
 * else is `role: 'voice-call'`, split by `mode` into `'hands-free'` or
 * `'call'` (`mode` undefined defaults to `'call'`, per `AudioSessionMode`'s
 * own doc comment above). `role: 'announcement'` is a spoken alert.
 */
export function deriveVoiceSurface(args: {
  role: AudioSessionRole;
  surfaceKind: AudioSurfaceKind;
  mode?: AudioSessionMode;
}): VoiceSurface {
  if (args.role === 'voice-note') return 'dictation';
  if (args.role === 'announcement') return 'announcement';
  if (args.surfaceKind === 'device') return 'device';
  if (args.mode === 'hands-free') return 'hands-free';
  return 'call';
}

/** A surface that holds a conversation, as opposed to dictation or a spoken alert. */
export type ConversationSurface = Exclude<VoiceSurface, 'dictation' | 'announcement'>;

/**
 * The backend a conversation surface runs on. A call from an app and
 * hands-free are voice agent calls (spec/07 § Two kinds of call); a voice
 * device follows the account's one call mode like every call button: `proxy`
 * is the voice agent, `direct` is the chat's agent with speech on the chat's
 * host (`local`).
 */
export function voiceBackendFor(
  callMode: CallMode,
  agent: VoiceAgentSetting,
  surface: ConversationSurface,
): VoiceBackend {
  if (surface === 'device' && callMode === 'direct') return 'local';
  // The Local voice agent is the host's own speech to text, text model and text to speech
  // run as one cascade; `local` is the turn-based tier that hands every utterance to the chat's agent.
  return agent.provider === 'local' ? 'cascade' : agent.provider;
}

/** A backend that runs on a provider's API and so needs a key on the host. */
export type HostedVoiceBackend =
  | Exclude<VoiceBackend, 'local' | 'cascade'>
  | 'deepgram'
  | 'deepinfra'
  | 'cartesia'
  | 'googlecloud'
  | 'elevenlabs'
  | 'assemblyai'
  | 'anthropic';

/** How each hosted backend's key is named to a person; never its env var. */
export const VOICE_BACKEND_KEY_LABEL: Record<HostedVoiceBackend, string> = {
  gemini: 'Gemini key',
  openai: 'OpenAI key',
  deepgram: 'Deepgram key',
  deepinfra: 'DeepInfra key',
  cartesia: 'Cartesia key',
  googlecloud: 'Google Cloud Speech key',
  elevenlabs: 'ElevenLabs key',
  assemblyai: 'AssemblyAI key',
  anthropic: 'Anthropic key',
};

/** How each surface is named on every screen, Settings → Voice included. */
export const VOICE_SURFACE_LABEL: Record<VoiceSurface, string> = {
  dictation: 'Dictation',
  device: 'Voice device',
  'hands-free': 'Hands-free',
  call: 'Call',
  announcement: 'Spoken alert',
};

/**
 * Which provider keys the account holds (`accountKeyIds`). A key being absent
 * is not a host fault: it only matters for a surface configured onto that
 * provider, and it fails that surface's sessions, never the host.
 */
export type VoiceKeys = Partial<Record<ProviderKeyId, boolean>>;

export * from './voiceReadiness.js';
export * from './voiceVideo.js';

/**
 * Surface → host control frame; FIRST frame after WS upgrade.
 * Carries the one-shot voice session token minted by the server's
 * `POST /api/voice/token`. Host verifies the token, binds the WS to
 * the (accountId, surfaceId, sessionId) triple, then transitions to
 * 'listening'.
 */
export const AudioSessionStartEvent = z
  .object({
    type: z.literal('audio.session_start'),
    sessionId: z.string().min(1),
    /**
     * The call this session carries (`call-model.ts`): the host's record of it,
     * which the surface holds the line of. Dialling it again after a drop or a
     * host restart puts a new session on the same call. Omitted by a build that
     * predates call records, and by every role but `voice-call`.
     */
    callId: z.string().min(1).optional(),
    accountId: z.string().min(1),
    surfaceId: z.string().min(1),
    surfaceKind: AudioSurfaceKind,
    chatId: z.string().min(1),
    role: AudioSessionRole,
    /**
     * Raw token. Schema accepts any string; the host's token-verifier
     * rejects empty/missing/malformed values with `auth_failed` instead
     * of the generic `invalid_frame` (group 14, DX m6).
     */
    token: z.string(),
    /**
     * Daemon-minted voice token forwarded to a `surfaceKind: 'device'`
     * session via the control-plane `session_start` frame (B-23-3
     * recommended resolution: host pushes the token rather than the
     * device calling `POST /api/voice/token` itself). Optional because
     * web/desktop/mobile surfaces continue to mint their own tokens via
     * the server HTTP route and place the result in `token` above.
     */
    voiceToken: z.string().optional(),
    /**
     * Physical voice-device identity (kitchen, bedroom, …). Present iff
     * `surfaceKind === 'device'` — the host's audio server enforces that
     * coupling at `session_start` (it rejects a device session with no
     * deviceId, and a non-device session that supplies one). It is the
     * deviceId the device announced over the host control plane; the host
     * stamps it onto the resulting `chat.input.source` (`kind: 'voice-device'`)
     * so the Speakers thread is tagged `[voice • device:<deviceId>]` and the
     * reply auto-routes TTS back to the originating device (spec/06 ## Reply
     * routing, spec/16).
     */
    deviceId: z.string().min(1).optional(),
    /**
     * Mode the session opens in (spec/07 § Session modes). Only meaningful for
     * `role: 'voice-call'`; omitted, the host treats the session as `call`,
     * which is what every other role is.
     */
    mode: AudioSessionMode.optional(),
    /**
     * The account's address word — what an utterance has to open with to become
     * a turn while the session is quiet (spec/07 § Temperaments). Carried by the
     * surface, which is where the setting is edited; omitted, the host uses
     * its default.
     */
    addressWord: z.string().min(1).optional(),
    /**
     * Seconds after Patch stops speaking in which an utterance still counts as
     * addressed in `hands-free` (spec/07 § Session modes). Omitted means 0, off.
     */
    followUpSeconds: HandsFreeFollowUpSeconds.optional(),
    /**
     * Smart Turn's probability at or above which a `hands-free` utterance is
     * finished (the account's `directCallTurnComplete`, spec/07 § Session modes).
     * Omitted is Smart Turn's own default, 0.5.
     */
    turnComplete: z.number().min(0).max(1).optional(),
    /** The account's `directCallVadThreshold` and `directCallMinSpeechMs`, for the same utterance cutting; omitted is Silero's default. */
    vadThreshold: z.number().min(0).max(1).optional(),
    minSpeechMs: z.number().int().positive().optional(),
    /**
     * Move a call here: the host closes every other `call` session on the same
     * chat (reason `transferred`) before this one opens, so the call is on one
     * device at a time (`07-voice-app.md` § A call can move between devices).
     */
    takeOver: z.boolean().optional(),
    /**
     * A surface redialling a call whose line dropped: the session it was last
     * live on. The host, which holds that session for `CALL_RESUME_WINDOW_MS`,
     * puts this connection back on it; a session it no longer holds (the
     * window ran out) ends the call with `ended_by_agent`. A session it has
     * never held (the host restarted) opens as a new call with the start
     * context, and the chat says so (`07-voice-app.md` § A dropped call comes back).
     */
    resumes: z.string().min(1).optional(),
    /**
     * The reason an agent gave when it called the user (`patch_call`), on the
     * call that answers it. The voice agent opens the call by saying it
     * (`07-voice-app.md` § Agent-initiated voice).
     */
    callReason: z.string().min(1).max(2000).optional(),
  })
  .strict();
export type AudioSessionStartEvent = z.infer<typeof AudioSessionStartEvent>;

/**
 * Surface → host: switch the open session's mode. Nothing is torn down — the
 * transport, the chat and the audio plane are identical across all three, and
 * only the turn-taking and audio policy differ.
 */
export const AudioModeEvent = z
  .object({
    type: z.literal('audio.mode'),
    sessionId: z.string().min(1),
    mode: AudioSessionMode,
  })
  .strict();
export type AudioModeEvent = z.infer<typeof AudioModeEvent>;

/**
 * Surface → host: synthesise and play `text` on this session, with no chat
 * turn behind it (spec/07 § Speaking with no session open). This is how an
 * `auto-notify` interrupt is spoken on a surface that is not in a conversation:
 * the surface opens a session that never starts its microphone, asks for the
 * message, plays it, and closes. There is no reply path — the host runs
 * Kokoro and streams the audio back, and that is all.
 */
export const AudioSpeakEvent = z
  .object({
    type: z.literal('audio.speak'),
    sessionId: z.string().min(1),
    text: z.string().min(1),
  })
  .strict();
export type AudioSpeakEvent = z.infer<typeof AudioSpeakEvent>;

/**
 * True iff the `surfaceKind` / `deviceId` coupling on an `audio.session_start`
 * is valid: device sessions MUST carry a deviceId; non-device sessions MUST
 * NOT. Returns an error string when invalid, or null when valid.
 */
export function validateDeviceIdCoupling(start: AudioSessionStartEvent): string | null {
  if (start.surfaceKind === 'device' && start.deviceId === undefined) {
    return "deviceId is required when surfaceKind === 'device'";
  }
  if (start.surfaceKind !== 'device' && start.deviceId !== undefined) {
    return "deviceId is only valid when surfaceKind === 'device'";
  }
  return null;
}

/**
 * Ends the session, either direction. `spec/03-wire-protocol.md` documents the
 * payload as `{reason}` alone, and that IS sufficient: one WS carries exactly
 * one session, whose id is already in the URL path (`/audio/<sessionId>`) and
 * bound by the verified token. `sessionId` is therefore OPTIONAL — a
 * spec-conformant client that sends only `{reason}` is accepted. When it IS
 * present the host requires it to match the bound session rather than
 * ignoring it (see audio/server.ts).
 */
export const AudioSessionEndEvent = z
  .object({
    type: z.literal('audio.session_end'),
    sessionId: z.string().min(1).optional(),
    /**
     * Why the session ended. `committed` / `cancelled` for a voice note (the
     * gesture-commit vs Esc), otherwise a human-readable reason.
     */
    reason: z.string().optional(),
  })
  .strict();
export type AudioSessionEndEvent = z.infer<typeof AudioSessionEndEvent>;

/**
 * Surface → host: the user has stopped dictating on a streaming engine
 * (spec/07 § Dictation engines). The host flushes the engine, waits for the
 * last words (and, with tidy-up on, for Whisper's pass over the last phrase)
 * and answers with one `audio.transcript_final` carrying the whole dictation.
 * The live text already is the transcript, so nothing is transcribed again.
 */
export const AudioDictationFinishEvent = z
  .object({
    type: z.literal('audio.dictation_finish'),
    sessionId: z.string().min(1),
  })
  .strict();
export type AudioDictationFinishEvent = z.infer<typeof AudioDictationFinishEvent>;

// --- streaming frames ------------------------------------------------------

/**
 * JSON announcement that a binary PCM blob follows on the SAME WS in the
 * very next frame. PCM16 frames are sent as binary WS messages: this event
 * is the metadata wrapper used when serialising a fixture stream into JSON
 * (e.g. tests, the model-bootstrap clip player). At runtime the binary
 * frame is interleaved with these JSON envelopes.
 */
export const AudioPcm16Event = z
  .object({
    type: z.literal('audio.pcm16'),
    /** ms-since-epoch when the chunk was captured / synthesised. */
    ts: z.number().int().nonnegative(),
    /** 16 kHz from surface, 24 kHz from host. */
    sampleRate: z.union([z.literal(16000), z.literal(24000)]),
    /** Number of int16 samples in the upcoming binary frame. */
    samples: z.number().int().positive(),
  })
  .strict();
export type AudioPcm16Event = z.infer<typeof AudioPcm16Event>;

// --- STT events ------------------------------------------------------------

export const AudioTranscriptPartialEvent = z
  .object({
    type: z.literal('audio.transcript_partial'),
    sessionId: z.string().min(1),
    text: z.string(),
  })
  .strict();
export type AudioTranscriptPartialEvent = z.infer<typeof AudioTranscriptPartialEvent>;

export const AudioTranscriptFinalEvent = z
  .object({
    type: z.literal('audio.transcript_final'),
    sessionId: z.string().min(1),
    text: z.string(),
    /** ms — STT latency from VAD-end to final transcript, for the budget telemetry. */
    sttLatencyMs: z.number().int().nonnegative().optional(),
    /**
     * Whether the utterance was addressed to Patch and so became a user turn.
     * Only ever `false` in a `waiting` or `working` session, for speech the mic
     * heard that was not addressed to it (spec/07 § Session modes) — the host
     * discards that text rather than delivering it, and the surface shows it as
     * heard-but-not-sent so the user can see the mic is alive. Omitted means
     * addressed.
     */
    addressed: z.boolean().optional(),
  })
  .strict();
export type AudioTranscriptFinalEvent = z.infer<typeof AudioTranscriptFinalEvent>;

// --- TTS events ------------------------------------------------------------

/** Host → surface JSON envelope: a TTS PCM chunk follows. */
export const AudioTtsChunkEvent = z
  .object({
    type: z.literal('audio.tts_chunk'),
    sessionId: z.string().min(1),
    samples: z.number().int().positive(),
    /** ms — Kokoro first-frame latency from text to audio, for the budget. */
    firstFrameLatencyMs: z.number().int().nonnegative().optional(),
  })
  .strict();
export type AudioTtsChunkEvent = z.infer<typeof AudioTtsChunkEvent>;

export const AudioTtsEndEvent = z
  .object({
    type: z.literal('audio.tts_end'),
    sessionId: z.string().min(1),
    /** True when Kokoro was halted mid-stream by barge-in. */
    bargedIn: z.boolean().optional(),
  })
  .strict();
export type AudioTtsEndEvent = z.infer<typeof AudioTtsEndEvent>;

// --- session state (surface-visible progress) ------------------------------

/**
 * The five phases of a voice session's turn cycle (mirrors
 * `VoiceSession['state']` in the host). Surfaces render this so the user can
 * SEE where the session is instead of an ambiguous "on call":
 *   connecting   — pre-session (the surface owns this locally before the WS is live)
 *   listening    — mic open, waiting for / hearing speech
 *   transcribing — end-of-utterance detected, STT running
 *   thinking     — transcript committed, the agent turn is running
 *   speaking     — TTS is streaming back
 */
export const AudioSessionStateName = z.enum([
  'connecting',
  'listening',
  'transcribing',
  'thinking',
  'speaking',
]);
export type AudioSessionStateName = z.infer<typeof AudioSessionStateName>;

/**
 * Host → surface: a session-state transition. Emitted on every meaningful
 * edge of the turn cycle (spec/15 § Voice states) so the call overlay can drive
 * a live LISTENING → TRANSCRIBING → THINKING → SPEAKING indicator from the wire
 * rather than guessing. Voice devices get it too, so any device can show what
 * the session is doing without inferring it. The
 * return-to-listening after TTS is signalled by `audio.tts_end`, so no state
 * frame follows a `tts_end` (surfaces map tts_end → listening themselves).
 */
export const AudioStateEvent = z
  .object({
    type: z.literal('audio.state'),
    sessionId: z.string().min(1),
    state: AudioSessionStateName,
  })
  .strict();
export type AudioStateEvent = z.infer<typeof AudioStateEvent>;

// --- barge-in + errors -----------------------------------------------------

export const AudioBargeInEvent = z
  .object({
    type: z.literal('audio.barge_in'),
    sessionId: z.string().min(1),
    /** ms — when the VAD fired during a 'speaking' state. */
    at: z.number().int().nonnegative(),
  })
  .strict();
export type AudioBargeInEvent = z.infer<typeof AudioBargeInEvent>;

/**
 * Host -> surface: the hands-free follow-up window (spec/07 § Session modes).
 * `seconds` above 0: Patch has finished speaking and an utterance in the next
 * `seconds` is addressed without the address word, so the surface shows the
 * window with a countdown it runs on its own clock. 0: the window has closed.
 */
export const AudioFollowUpEvent = z
  .object({
    type: z.literal('audio.follow_up'),
    sessionId: z.string().min(1),
    seconds: z.number().int().nonnegative(),
  })
  .strict();
export type AudioFollowUpEvent = z.infer<typeof AudioFollowUpEvent>;

/**
 * Host -> surface: the voice agent moved the call to another chat with its
 * switch chat tool (spec/07 § A call stays on its chat). The call carries on;
 * the surface's call bar names the new chat from here on.
 */
export const AudioChatSwitchedEvent = z
  .object({
    type: z.literal('audio.chat_switched'),
    sessionId: z.string().min(1),
    chatId: z.string().min(1),
  })
  .strict();
export type AudioChatSwitchedEvent = z.infer<typeof AudioChatSwitchedEvent>;

/**
 * Host -> surface: the voice agent passed a request to the chat's agent and it
 * is queued (pass to agent answered "received"). The device plays the passed
 * to agent sound (spec/07 § Call sounds).
 */
export const AudioPassedToAgentEvent = z
  .object({
    type: z.literal('audio.passed_to_agent'),
    sessionId: z.string().min(1),
  })
  .strict();
export type AudioPassedToAgentEvent = z.infer<typeof AudioPassedToAgentEvent>;

/**
 * Host -> surface: the provider's session limit ended its session and the call
 * went on in a new one. The call bar does not change; the device plays the
 * switch-over sound (spec/07 § A provider's session limit).
 */
export const AudioCallSwitchedEvent = z
  .object({
    type: z.literal('audio.call_switched'),
    sessionId: z.string().min(1),
  })
  .strict();
export type AudioCallSwitchedEvent = z.infer<typeof AudioCallSwitchedEvent>;

// --- video (spec/07 § Video on a call) ---------------------------------------

/**
 * Surface -> host: one captured frame, already downscaled to a JPEG. The host
 * hands it to the provider as it is: no decoding, no analysis, nothing kept.
 */
export const AudioVideoFrameEvent = z
  .object({
    type: z.literal('audio.video_frame'),
    sessionId: z.string().min(1),
    source: VideoSource,
    mimeType: z.literal('image/jpeg'),
    /** The JPEG, base64. */
    data: z.string().min(1).max(MAX_VIDEO_FRAME_BASE64),
  })
  .strict();
export type AudioVideoFrameEvent = z.infer<typeof AudioVideoFrameEvent>;

/**
 * Surface -> host: the camera or the share started or stopped. The host clears
 * what the provider still holds of the picture when it stops, so the voice
 * never believes it can still see.
 */
export const AudioVideoStateEvent = z
  .object({
    type: z.literal('audio.video_state'),
    sessionId: z.string().min(1),
    on: z.boolean(),
  })
  .strict();
export type AudioVideoStateEvent = z.infer<typeof AudioVideoStateEvent>;

/**
 * Host -> surface: the call's cost passed a multiple of the warning setting
 * (`callCostWarnUsd`). The call bar shows it; the call goes on.
 */
export const AudioCostWarningEvent = z
  .object({
    type: z.literal('audio.cost_warning'),
    sessionId: z.string().min(1),
    /** What the call has cost. */
    usd: z.number().nonnegative(),
    /** Set when the cost passed a multiple of the warning amount: that multiple, in US dollars. */
    passedUsd: z.number().positive().optional(),
    /** Set when the voice has said the call is about to end: the cost it ends at, in US dollars. */
    endsAtUsd: z.number().positive().optional(),
  })
  .strict();
export type AudioCostWarningEvent = z.infer<typeof AudioCostWarningEvent>;

export const AudioErrorCode = z.enum([
  'auth_failed',
  'token_expired',
  'token_replayed',
  'concurrency_cap',
  'whisper_unavailable',
  'tts_unavailable',
  /**
   * The microphone has delivered nothing but digital silence for the first 5
   * seconds of the call's audio (spec/07). A notice: silence never ends a call. On macOS that is what an app without
   * microphone permission is given instead of an error.
   */
  'mic_silent',
  /**
   * Native-tier (Gemini Live) session could not open or died mid-session —
   * a rejected connection or a backend error (a missing key is
   * `voice_key_missing`). Kept
   * distinct from `whisper_unavailable`/`tts_unavailable` because the
   * native tier has no separate STT/TTS stage to blame (spec/07 § Native).
   */
  'gemini_unavailable',
  /**
   * OpenAI Realtime counterpart of `gemini_unavailable`: the hosted session
   * could not open (rejected connection) or died / errored mid-session. Also raised when an OpenAI transcription
   * request for dictation fails. Never answered by quietly running `local`.
   */
  'openai_unavailable',
  /** ElevenLabs Agents counterpart of `openai_unavailable`. Never answered by running another backend. */
  'elevenlabs_unavailable',
  /** The Local voice agent's cascade (speech to text, text model, text to speech) could not run a turn. Never answered by another engine. */
  'local_unavailable',
  'sdk_error',
  'invalid_frame',
  /**
   * A control frame carried a field this host no longer accepts: the surface
   * runs an older protocol. Closes with `CLOSE_CLIENT_TOO_OLD` (4426); the
   * surface updates itself rather than redialling the same frame.
   */
  'client_too_old',
  'session_not_found',
  /**
   * The chat's host is offline, or is online but has not declared an
   * `audioRelayHost` the server can reach it at (spec/07 § Voice is a
   * per-host capability — a host the server cannot reach only dials OUT to
   * it, so a voice session for a chat there has to be relayed and the relay
   * has nowhere to go). Raised by the SERVER before any audio is accepted,
   * mirroring `session_not_found`'s own before-any-audio timing.
   */
  'host_unreachable',
  /**
   * The surface's `voiceConfig` cell is accepted by the settings schema but
   * has no implementation yet (spec/07 § Voice — a config matrix). NO SILENT
   * FALLBACK: refuse the session loudly rather than quietly running a
   * different engine than the one configured.
   */
  'voice_config_not_implemented',
  /**
   * The surface is configured onto a hosted backend whose key this host does
   * not hold. `message` is `voiceKeyMissingMessage(...)` — a complete sentence
   * naming the key and the Settings → Voice fix — and surfaces show it as is.
   * Never answered by running `local` instead; never a reason not to boot.
   */
  'voice_key_missing',
  /**
   * The host has not installed its voice component (onnxruntime, sherpa-onnx
   * and the VAD / turn models), which the local voice pipeline cannot run
   * without. `message` names the component and where to install it. Never
   * answered by running without voice activity detection.
   */
  'voice_component_missing',
  /**
   * Dictation on the `deepgram` engine: the streaming connection could not
   * open, or Deepgram failed mid-dictation. The live words ARE the transcript
   * on this engine, so the dictation has failed and the surface says so. Never
   * answered by quietly transcribing with another engine.
   */
  'deepgram_unavailable',
  /** The same, for dictation on the `elevenlabs` (Scribe) engine. */
  'elevenlabs_unavailable',
  /**
   * One of the voice agent's tools failed (a request could not be passed to
   * the chat's agent, a chat could not be read). The voice agent is told too;
   * the call carries on.
   */
  'voice_tool_failed',
  /** An MCP server's tools could not be read for this call; the call carries on without them. */
  'voice_mcp_unavailable',
  /**
   * A provider's session limit ended its session and a new one could not be
   * opened to carry the call on. Ends the call.
   */
  'voice_session_limit',
  /**
   * A voice provider refused the call, speech or transcription because its
   * account is out of credits (spec/07 § A provider that is out of credits).
   * `message` is the whole sentence, with the fix; `provider` and `resetsAt`
   * say which provider and when it comes back, where the provider says.
   */
  'voice_provider_limit',
  /** The call reached the cost the account set to end calls at (`callCostAutoStopUsd`). Ends the call; `message` is the whole sentence. */
  'voice_cost_limit',
  /** A video frame reached a call whose voice agent takes no video. The surface should not have offered it; the call carries on without it. */
  'video_unsupported',
]);
export type AudioErrorCode = z.infer<typeof AudioErrorCode>;

/**
 * The errors a call carries on through: shown on the call bar, never a reason
 * to end the call. Every other `audio.error` ends it.
 */
export const AUDIO_NOTICE_CODES: ReadonlySet<AudioErrorCode> = new Set([
  'voice_tool_failed',
  'voice_mcp_unavailable',
  'mic_silent',
  'video_unsupported',
]);

/**
 * The errors whose `message` is already the whole sentence for the call bar
 * (what is wrong and where to fix it): a surface shows it as is, without
 * prefixing the code.
 */
export const AUDIO_WHOLE_SENTENCE_CODES: ReadonlySet<AudioErrorCode> = new Set([
  'voice_key_missing',
  'mic_silent',
  'voice_provider_limit',
  'voice_cost_limit',
  'video_unsupported',
]);

export const AudioErrorEvent = z
  .object({
    type: z.literal('audio.error'),
    code: AudioErrorCode,
    message: z.string(),
    sessionId: z.string().min(1).optional(),
    /** `voice_provider_limit` only: the provider that is out of credits. */
    provider: LimitedProvider.optional(),
    /** `voice_provider_limit` only: ms epoch the credits return, when the provider says. */
    resetsAt: z.number().int().positive().optional(),
  })
  .strict();
export type AudioErrorEvent = z.infer<typeof AudioErrorEvent>;

// --- line liveness + call log (spec/07 § A dropped call comes back) ---------

/** How often the host sends a heartbeat on a call. */
export const HEARTBEAT_INTERVAL_MS = 1_000;
/**
 * A surface that has heard nothing from the host for this long shows and sounds
 * lost contact: three missed heartbeats, so one late frame is not shown. It
 * never ends the line; only the transport closing does.
 */
export const HEARTBEAT_LOST_AFTER_MS = 3 * HEARTBEAT_INTERVAL_MS;

/**
 * How long the host keeps a call's session after its device's line goes quiet,
 * waiting for the device to resume it (spec/07 § Fixed timings): about the
 * span of the device's redial schedule, so a stall or a release restarting
 * the server is ridden out, while a phone that is gone for good costs the
 * provider two minutes of silence.
 */
export const CALL_RESUME_WINDOW_MS = 120_000;

/** The call line written when a call goes on in a new provider session (its limit, an idle close, a dropped transport). */
export const CALL_SWITCHED_LINE = 'Switched to a new call';

/** The call line written when the host restarted during a call and came back (spec/07 § Call lines). */
export const CALL_HOST_BACK_LINE = 'Host back online';

/**
 * What a call has cost so far, in US dollars (spec/07 § Call cost). `estimate`
 * is true when part of the price is not known until the call ends (ElevenLabs
 * reports its charge only then), so the figure is what is known, shown with "≈".
 */
export const LiveCallCost = z
  .object({
    /** `null`: the model's price is not known, which the bar and lines say outright. */
    usd: z.number().nonnegative().nullable(),
    estimate: z.boolean(),
  })
  .strict();
export type LiveCallCost = z.infer<typeof LiveCallCost>;

/** Dollars as the call lines print them: pennies matter, so two significant figures below 10 cents. */
export function formatUsd(usd: number): string {
  if (usd === 0) return '$0';
  // `toFixed` rather than printing the number: below 1e-6 a number prints as `5e-7`.
  if (usd < 0.1) {
    const sig = Number(usd.toPrecision(2));
    const decimals = Math.min(20, Math.max(2, 1 - Math.floor(Math.log10(sig))));
    return `$${sig.toFixed(decimals)}`.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  }
  return `$${usd.toFixed(2)}`;
}

/**
 * How long a call has run, as its bar counts it: the time it was open, less the
 * time it spent Paused (nothing listens then, so nothing runs). `pausedAt` is
 * when the current pause began, `pausedMs` what earlier pauses added up to.
 */
export function callElapsedMs(c: {
  startedAt: number;
  now: number;
  pausedAt: number | null;
  pausedMs: number;
}): number {
  return Math.max(0, (c.pausedAt ?? c.now) - c.startedAt - c.pausedMs);
}

/** A call's pause bookkeeping after it pauses (`paused`) or resumes (null) at `now`. */
export function pausedClock(
  c: { pausedAt: number | null; pausedMs: number },
  paused: boolean,
  now: number,
): { pausedAt: number | null; pausedMs: number } {
  if (paused) return { pausedAt: c.pausedAt ?? now, pausedMs: c.pausedMs };
  return { pausedAt: null, pausedMs: c.pausedMs + (c.pausedAt === null ? 0 : now - c.pausedAt) };
}

/** A call bar's running cost: `$0.02`, or `≈ $0.02` when it is an estimate. */
export function formatCallCost(cost: LiveCallCost): string {
  if (cost.usd === null) return 'cost unknown';
  return `${cost.estimate ? '≈ ' : ''}${formatUsd(cost.usd)}`;
}

/**
 * Both ways on every app audio session. The host sends one every `HEARTBEAT_INTERVAL_MS`,
 * numbered from 0 per session and carrying the round trip it last measured and
 * what the call has cost so far; the surface echoes each back with the same `n`
 * and nothing else, which is how the host measures the round trip.
 */
export const AudioHeartbeatEvent = z
  .object({
    type: z.literal('audio.heartbeat'),
    sessionId: z.string().min(1),
    /** The heartbeat's number, from 0 per session. */
    n: z.number().int().nonnegative(),
    /** Host → surface: the last round trip the host measured, in ms. */
    rttMs: z.number().nonnegative().optional(),
    /** Host → surface: what the call has cost so far (`usd: null` when the model's price is unknown). */
    cost: LiveCallCost.optional(),
  })
  .strict();
export type AudioHeartbeatEvent = z.infer<typeof AudioHeartbeatEvent>;

/**
 * A surface's answer to a host heartbeat: the same number, sent straight back.
 * Every app audio session answers every heartbeat, whatever kind of session it
 * is (a call, dictation, a spoken alert): the host judges the device by what it
 * hears from it, and a session with no microphone has nothing else to say.
 */
export function heartbeatEcho(frame: AudioHeartbeatEvent): AudioHeartbeatEvent {
  return { type: 'audio.heartbeat', sessionId: frame.sessionId, n: frame.n };
}

/** Why a call's audio stopped (spec/07 § Call logs). */
export const CallStopReason = z.enum([
  /** The audio connection closed under a live call. */
  'connection_closed',
  /** The server reported the chat's host gone mid-call. */
  'host_unreachable',
  /** A redial was not acknowledged in time. */
  'connect_timeout',
  /** Another app took the audio focus (Android). */
  'audio_focus_taken',
  /** An audio device was added or removed (headset, Bluetooth). */
  'output_device_changed',
]);
export type CallStopReason = z.infer<typeof CallStopReason>;

const callLogBase = {
  /** ms since epoch, on the surface's clock. */
  at: z.number().int().nonnegative(),
  /** The session the entry is about — not necessarily the one it is sent on. */
  sessionId: z.string().min(1),
};

/** The steps of a spoken alert on the surface that plays it (spec/07 § Speaking with no session open). */
export const AnnouncementStep = z.enum([
  /** The surface was told to speak. */
  'speak_received',
  /** The audio connection to the host opened and the host was asked to speak. */
  'open',
  /** The first synthesised audio arrived. */
  'first_audio',
  /** The surface began playing it. */
  'playback_start',
  /** The host said the message is finished. */
  'playback_end',
  /** The session was closed, and `detail` says why. */
  'closed',
]);
export type AnnouncementStep = z.infer<typeof AnnouncementStep>;

/** One record in a call's log (spec/07 § Call logs). */
export const CallLogEntry = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('announcement'),
      ...callLogBase,
      step: AnnouncementStep,
      /** The call the alert was for, so the server's decision and this line match up. */
      callId: z.string().min(1).optional(),
      detail: z.string().max(500).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('audio_stopped'),
      ...callLogBase,
      reason: CallStopReason,
      detail: z.string().max(500).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('quality'),
      ...callLogBase,
      /** Heartbeats heard on the session. */
      heartbeats: z.number().int().nonnegative(),
      /** Heartbeats never heard (gaps in their numbers). */
      lost: z.number().int().nonnegative(),
      /** Heartbeats that came more than half an interval late. */
      late: z.number().int().nonnegative(),
      /** The longest the surface went without one, in ms. */
      maxGapMs: z.number().int().nonnegative(),
      /** Round trips the host reported, in ms. */
      rttMs: z.object({ min: z.number(), avg: z.number(), max: z.number() }).strict().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('reconnected'),
      ...callLogBase,
      /** How long the line was down, in ms. */
      downMs: z.number().int().nonnegative(),
      /** How many dials it took. */
      attempts: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('turn'),
      ...callLogBase,
      /** End of the user's speech to their words coming back. */
      speechToTextMs: z.number().int().nonnegative().optional(),
      /** Their words to the first audio of the reply. */
      modelMs: z.number().int().nonnegative().optional(),
      /** The first audio of the reply to its end. */
      voiceMs: z.number().int().nonnegative().optional(),
    })
    .strict(),
]);
export type CallLogEntry = z.infer<typeof CallLogEntry>;

/** Most entries one `audio.call_log` carries. */
export const CALL_LOG_MAX_ENTRIES = 500;

/**
 * Surface → host: the call's log since it was last sent, on reconnect and at
 * the end (spec/07 § Call logs). The host writes it to its own log.
 */
export const AudioCallLogEvent = z
  .object({
    type: z.literal('audio.call_log'),
    sessionId: z.string().min(1),
    entries: z.array(CallLogEntry).max(CALL_LOG_MAX_ENTRIES),
    /** Entries the surface dropped because the log outgrew `CALL_LOG_MAX_ENTRIES`. */
    dropped: z.number().int().positive().optional(),
  })
  .strict();
export type AudioCallLogEvent = z.infer<typeof AudioCallLogEvent>;

/**
 * What a surface keeps about one spoken alert so a failed one explains itself
 * (spec/07 § Call logs). Steps are marked as they happen, possibly before there
 * is a session to name; `flush` stamps them with the session and hands them to
 * the host as an `audio.call_log`, which writes them to its own log. `flush`
 * can run only while the session's socket is open, so the surface flushes
 * just before it closes the session itself.
 */
export class AnnouncementLog {
  private readonly steps: { at: number; step: AnnouncementStep; detail?: string }[] = [];

  constructor(
    private readonly callId: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** Record a step once: a repeat (a second audio frame) says nothing new. */
  mark(step: AnnouncementStep, detail?: string): void {
    if (step !== 'closed' && this.steps.some((s) => s.step === step)) return;
    this.steps.push({ at: this.now(), step, ...(detail !== undefined ? { detail } : {}) });
  }

  has(step: AnnouncementStep): boolean {
    return this.steps.some((s) => s.step === step);
  }

  /** Every step so far, for the surface's own console. */
  summary(): string {
    return this.steps.map((s) => `${s.step}${s.detail ? `(${s.detail})` : ''}@${s.at}`).join(' ');
  }

  /** The log as a frame for `sessionId`, or `null` when there is nothing to say. */
  frame(sessionId: string): AudioCallLogEvent | null {
    if (this.steps.length === 0) return null;
    return {
      type: 'audio.call_log',
      sessionId,
      entries: this.steps.map((s) => ({
        kind: 'announcement' as const,
        at: s.at,
        sessionId,
        step: s.step,
        callId: this.callId,
        ...(s.detail !== undefined ? { detail: s.detail.slice(0, 500) } : {}),
      })),
    };
  }
}

// --- direct provider sessions (spec/07 § Direct provider sessions) ----------

/**
 * Host → surface: the call runs straight between this surface and the provider.
 * The host minted a short-lived client secret from the account's key with the
 * model, voice, instructions and tools already fixed in it; the surface opens
 * the provider session with it and sends the host nothing but what the chat
 * needs (tool calls, transcript, usage). No audio crosses the host.
 */
export const AudioDirectSessionEvent = z
  .object({
    type: z.literal('audio.direct_session'),
    sessionId: z.string().min(1),
    provider: z.literal('openai'),
    model: z.string().min(1),
    /** The client secret. Short-lived and good for one session; never the account's key. */
    clientSecret: z.string().min(1),
    /** ms since epoch when the secret stops being accepted for opening a session. */
    expiresAt: z.number().int().nonnegative(),
  })
  .strict();
export type AudioDirectSessionEvent = z.infer<typeof AudioDirectSessionEvent>;

/** Surface → host: the provider called one of the voice agent's tools; the host runs it. */
export const AudioDirectToolCallEvent = z
  .object({
    type: z.literal('audio.direct_tool_call'),
    sessionId: z.string().min(1),
    callId: z.string().min(1),
    name: z.string().min(1),
    /** The arguments exactly as the provider gave them (a JSON string). */
    arguments: z.string(),
  })
  .strict();
export type AudioDirectToolCallEvent = z.infer<typeof AudioDirectToolCallEvent>;

/** Host → surface: what a tool answered; the surface hands it to the provider. */
export const AudioDirectToolResultEvent = z
  .object({
    type: z.literal('audio.direct_tool_result'),
    sessionId: z.string().min(1),
    callId: z.string().min(1),
    output: z.string(),
  })
  .strict();
export type AudioDirectToolResultEvent = z.infer<typeof AudioDirectToolResultEvent>;

/**
 * Host → surface: something for the voice to say. `verbatim: false` is a push
 * (an answer to speak about, sent when nobody is talking); `true` reads the text
 * out as written, outside the conversation.
 */
export const AudioDirectSayEvent = z
  .object({
    type: z.literal('audio.direct_say'),
    sessionId: z.string().min(1),
    text: z.string().min(1),
    verbatim: z.boolean(),
  })
  .strict();
export type AudioDirectSayEvent = z.infer<typeof AudioDirectSayEvent>;

/**
 * Surface → host: words of the conversation, for the chat's record. `text` is the
 * whole turn so far; `final` closes it. `cut` (assistant only): the user spoke over
 * it and `text` is what the provider says was heard.
 */
export const AudioDirectTranscriptEvent = z
  .object({
    type: z.literal('audio.direct_transcript'),
    sessionId: z.string().min(1),
    role: z.enum(['user', 'assistant']),
    itemId: z.string().min(1),
    text: z.string(),
    final: z.boolean(),
    cut: z.boolean().optional(),
  })
  .strict();
export type AudioDirectTranscriptEvent = z.infer<typeof AudioDirectTranscriptEvent>;

/** Surface → host: the usage the provider reported for one response, as it came, for the call's cost. */
export const AudioDirectUsageEvent = z
  .object({
    type: z.literal('audio.direct_usage'),
    sessionId: z.string().min(1),
    usage: z.record(z.string(), z.unknown()),
  })
  .strict();
export type AudioDirectUsageEvent = z.infer<typeof AudioDirectUsageEvent>;

/**
 * Surface → host: the provider reported an error on the session the surface
 * opened. The host judges it as it does a provider it holds itself (out of
 * credits is remembered, anything else ends the call loudly).
 */
export const AudioDirectErrorEvent = z
  .object({
    type: z.literal('audio.direct_error'),
    sessionId: z.string().min(1),
    code: z.string().optional(),
    message: z.string(),
  })
  .strict();
export type AudioDirectErrorEvent = z.infer<typeof AudioDirectErrorEvent>;

// --- union -----------------------------------------------------------------

export const AudioEvent = z.discriminatedUnion('type', [
  AudioSessionStartEvent,
  AudioSessionEndEvent,
  AudioModeEvent,
  AudioSpeakEvent,
  AudioDictationFinishEvent,
  AudioPcm16Event,
  AudioTranscriptPartialEvent,
  AudioTranscriptFinalEvent,
  AudioTtsChunkEvent,
  AudioTtsEndEvent,
  AudioStateEvent,
  AudioBargeInEvent,
  AudioFollowUpEvent,
  AudioErrorEvent,
  AudioHeartbeatEvent,
  AudioCallLogEvent,
  AudioChatSwitchedEvent,
  AudioPassedToAgentEvent,
  AudioCallSwitchedEvent,
  AudioVideoFrameEvent,
  AudioVideoStateEvent,
  AudioCostWarningEvent,
  AudioDirectSessionEvent,
  AudioDirectToolCallEvent,
  AudioDirectToolResultEvent,
  AudioDirectSayEvent,
  AudioDirectTranscriptEvent,
  AudioDirectUsageEvent,
  AudioDirectErrorEvent,
]);
export type AudioEvent = z.infer<typeof AudioEvent>;
export type AudioEventType = AudioEvent['type'];

export const AUDIO_EVENT_SCHEMAS = {
  'audio.session_start': AudioSessionStartEvent,
  'audio.session_end': AudioSessionEndEvent,
  'audio.mode': AudioModeEvent,
  'audio.speak': AudioSpeakEvent,
  'audio.dictation_finish': AudioDictationFinishEvent,
  'audio.pcm16': AudioPcm16Event,
  'audio.transcript_partial': AudioTranscriptPartialEvent,
  'audio.transcript_final': AudioTranscriptFinalEvent,
  'audio.tts_chunk': AudioTtsChunkEvent,
  'audio.tts_end': AudioTtsEndEvent,
  'audio.state': AudioStateEvent,
  'audio.barge_in': AudioBargeInEvent,
  'audio.follow_up': AudioFollowUpEvent,
  'audio.error': AudioErrorEvent,
  'audio.heartbeat': AudioHeartbeatEvent,
  'audio.call_log': AudioCallLogEvent,
  'audio.chat_switched': AudioChatSwitchedEvent,
  'audio.passed_to_agent': AudioPassedToAgentEvent,
  'audio.call_switched': AudioCallSwitchedEvent,
  'audio.video_frame': AudioVideoFrameEvent,
  'audio.video_state': AudioVideoStateEvent,
  'audio.cost_warning': AudioCostWarningEvent,
  'audio.direct_session': AudioDirectSessionEvent,
  'audio.direct_tool_call': AudioDirectToolCallEvent,
  'audio.direct_tool_result': AudioDirectToolResultEvent,
  'audio.direct_say': AudioDirectSayEvent,
  'audio.direct_transcript': AudioDirectTranscriptEvent,
  'audio.direct_usage': AudioDirectUsageEvent,
  'audio.direct_error': AudioDirectErrorEvent,
} as const satisfies Record<AudioEventType, z.ZodTypeAny>;

export function encodeAudio(event: AudioEvent): string {
  return JSON.stringify(event);
}

export function decodeAudio(raw: string | Buffer | ArrayBuffer | Uint8Array): AudioEvent {
  let text: string;
  if (typeof raw === 'string') text = raw;
  else if (raw instanceof Uint8Array) text = Buffer.from(raw).toString('utf8');
  else if (raw instanceof ArrayBuffer) text = Buffer.from(raw).toString('utf8');
  else throw new Error('decodeAudio: unsupported frame type');
  const parsed: unknown = JSON.parse(text);
  return AudioEvent.parse(parsed);
}

/**
 * Dictation preview before a chat exists (the new-chat screen): the voice
 * session is scoped to a HOST, named `draft:<hostId>` in place of a chatId.
 * Only the `voice-note` role may use it — it carries no chat context.
 */
export const DRAFT_DICTATION_PREFIX = 'draft:';

export function draftDictationChatId(hostId: string): string {
  return `${DRAFT_DICTATION_PREFIX}${hostId}`;
}

/** The host a `draft:<hostId>` pseudo-chat id names, or null for a real chat id. */
export function draftDictationHostId(chatId: string): string | null {
  return chatId.startsWith(DRAFT_DICTATION_PREFIX) && chatId.length > DRAFT_DICTATION_PREFIX.length
    ? chatId.slice(DRAFT_DICTATION_PREFIX.length)
    : null;
}

/**
 * The voices a Gemini Live call can speak in (Gemini's prebuilt voices), for
 * Settings → Voice. Unset (`geminiVoice` absent) is Gemini's own default.
 */
export const GEMINI_VOICES: readonly string[] = [
  'Puck',
  'Charon',
  'Kore',
  'Fenrir',
  'Aoede',
  'Leda',
  'Orus',
  'Zephyr',
  'Callirrhoe',
  'Autonoe',
  'Enceladus',
  'Iapetus',
  'Umbriel',
  'Algieba',
  'Despina',
  'Erinome',
  'Algenib',
  'Rasalgethi',
  'Laomedeia',
  'Achernar',
  'Alnilam',
  'Schedar',
  'Gacrux',
  'Pulcherrima',
  'Achird',
  'Zubenelgenubi',
  'Vindemiatrix',
  'Sadachbia',
  'Sadaltager',
  'Sulafat',
];

/** The voices OpenAI's speech endpoint (`/v1/audio/speech`) speaks in; its API has no voice list. */
export const OPENAI_TTS_VOICES: readonly string[] = [
  'alloy',
  'ash',
  'ballad',
  'coral',
  'echo',
  'fable',
  'nova',
  'onyx',
  'sage',
  'shimmer',
  'verse',
];

/** The voices an OpenAI Realtime call can speak in. Unset (`openaiVoice` absent) is `marin`. */
export const OPENAI_VOICES: readonly string[] = [
  'marin',
  'cedar',
  'alloy',
  'ash',
  'ballad',
  'coral',
  'echo',
  'sage',
  'shimmer',
  'verse',
];

// --- devices in use, and voice devices' state (Settings, every surface) ------

/** A device not heard from for this long is most likely gone (spec/14 § Devices). */
export const UNUSED_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

export interface DeviceUseFacts {
  /** Epoch seconds it was set up. */
  issuedAt: number;
  /** Epoch ms it last connected, to the hour; null until it has. */
  lastSeenAt: number | null;
  status: 'online' | 'stale' | 'offline';
  isCurrent: boolean;
}

/** When a device was last in use: its last connection, else when it was set up. */
export const deviceLastUsedAt = (d: Pick<DeviceUseFacts, 'issuedAt' | 'lastSeenAt'>): number =>
  d.lastSeenAt ?? d.issuedAt * 1000;

/** This device, an online one, and one heard from within the month are in use. */
export function deviceInUse(d: DeviceUseFacts, now: number): boolean {
  return d.isCurrent || d.status === 'online' || now - deviceLastUsedAt(d) < UNUSED_AFTER_MS;
}

/** The devices still in use, and those unused for a month (offered for removal together). */
export function splitByUse<T extends DeviceUseFacts>(
  devices: readonly T[],
  now: number,
): { active: T[]; unused: T[] } {
  return {
    active: devices.filter((d) => deviceInUse(d, now)),
    unused: devices.filter((d) => !deviceInUse(d, now)),
  };
}

/** A voice device's state in a word. One nobody has connected yet is waiting for it. */
export function voiceDeviceState(d: Pick<DeviceUseFacts, 'status' | 'lastSeenAt'>): {
  text: 'Online' | 'Offline' | 'Waiting for device';
  state: 'on' | 'wait' | 'off';
} {
  if (d.status === 'online') return { text: 'Online', state: 'on' };
  if (d.lastSeenAt === null) return { text: 'Waiting for device', state: 'wait' };
  return { text: 'Offline', state: 'off' };
}

/** Whether the account's calls tell voices apart: only the OpenAI voice agent does (spec/16 § Who is speaking). */
export function speakersRecognised(callMode: CallMode, provider: string): boolean {
  return callMode === 'proxy' && provider === 'openai';
}

// ── The self-preview on a call (spec/07 § Video on a call) ──────────────────
// A small window that floats over the conversation. Web, desktop and the phone
// all size it and snap it to a corner with these, so they cannot drift apart.

export type PreviewCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export type PreviewSize = 'small' | 'large';

/** The preview's width as a share of the screen: about a quarter, and a tap makes it larger. */
const PREVIEW_WIDTH_SHARE: Record<PreviewSize, number> = { small: 0.28, large: 0.42 };
/** A wide screen would make 28% enormous; these keep it a corner window. */
const PREVIEW_MIN_WIDTH = 112;
const PREVIEW_MAX_WIDTH: Record<PreviewSize, number> = { small: 180, large: 260 };
/** The preview is portrait, as the camera is held. */
const PREVIEW_ASPECT = 4 / 3;

/** The preview's size in px on a screen `areaWidth` px wide. */
export function previewBox(
  areaWidth: number,
  size: PreviewSize,
): { width: number; height: number } {
  const width = Math.round(
    Math.min(
      PREVIEW_MAX_WIDTH[size],
      Math.max(PREVIEW_MIN_WIDTH, areaWidth * PREVIEW_WIDTH_SHARE[size]),
    ),
  );
  return { width, height: Math.round(width * PREVIEW_ASPECT) };
}

/** Where a preview of `box` sits, top-left, when snapped to `corner` of `area` with `margin` all round. */
export function previewOrigin(
  corner: PreviewCorner,
  area: { width: number; height: number },
  box: { width: number; height: number },
  margin: number,
): { x: number; y: number } {
  return {
    x: corner.endsWith('left') ? margin : Math.max(margin, area.width - box.width - margin),
    y: corner.startsWith('top') ? margin : Math.max(margin, area.height - box.height - margin),
  };
}

/** The corner nearest where the preview was let go: `centre` is its middle, in `area`. */
export function nearestPreviewCorner(
  centre: { x: number; y: number },
  area: { width: number; height: number },
): PreviewCorner {
  const vertical = centre.y < area.height / 2 ? 'top' : 'bottom';
  const horizontal = centre.x < area.width / 2 ? 'left' : 'right';
  return `${vertical}-${horizontal}`;
}
