// Direct calls (spec/07 § Direct calls; spec/05 § Speech engines).
//
// A direct call has no voice agent: the device turns speech into text, sends it
// to the chat as the user's turn, and reads the chat agent's reply aloud. Every
// app surface reports which speech engines it can run for one — on-device
// engines it has installed, cloud engines the account has a key for — and the
// account has one setup for every device (`directCall`). A cloud engine
// is reached through the chat's host, which holds the key; the device never
// holds one.
//
// NO FALLBACK: a setup naming an engine the device does not report is refused,
// naming it; nothing is answered by another engine.

import { speakableText } from './speakable.js';
import { z } from 'zod';
import { openEnum, type Open } from './openEnum.js';
import { TTS_BACKEND_LABEL, TTS_BACKEND_PROVIDER, type TtsVoice } from './tts.js';
import { deepinfraVoicesFor } from './deepinfra.js';
import {
  voiceCatalogView,
  type CatalogHost,
  type CatalogProvider,
  type VoiceKeys,
} from './audio.js';
import {
  SoundValues,
  soundProblem,
  soundValues,
  toneFor,
  type VoiceEngine,
  type VoiceTones,
} from './voiceEngines.js';

/** Speech to text engines: on the device (Parakeet in the desktop app, Android's recogniser) or in the cloud. */
// Open: this list grows, and an older reader must not refuse a frame using a new value
// (spec/03 § Forward compatibility).
export const DirectSttEngine = openEnum([
  'parakeet',
  'android',
  'groq',
  'elevenlabs',
  'deepgram',
  'openai',
  'deepinfra',
  // Deepgram Flux: streams the call's microphone and ends the turn itself (spec/07 § Direct calls).
  'deepgram-flux',
]);
/** A value this build knows. A decoded one may also be `UnknownEnumValue`. */
export type DirectSttEngine = (typeof DirectSttEngine.options)[number];

/** Text to speech engines: on the device (Kokoro on a computer that has it, Android's voices) or in the cloud. */
// Open: engines get added, and an older reader must not refuse a frame naming one.
export const DirectTtsEngine = openEnum([
  'kokoro',
  'android',
  'elevenlabs',
  'openai',
  // The host's other speech engines (tts.ts `TtsBackendId`), each spoken through the chat's host.
  'gemini',
  'deepgram',
  'deepinfra',
  'cartesia',
  'google-neural2',
  'google-chirp3',
]);
/** An engine this build knows. A decoded value may also be `UnknownEnumValue`. */
export type DirectTtsEngine = (typeof DirectTtsEngine.options)[number];

export const SpeechEngineWhere = z.enum(['device', 'cloud']);
export type SpeechEngineWhere = z.infer<typeof SpeechEngineWhere>;

/** The cloud engines, each reached through the chat's host. */
export const CLOUD_STT_ENGINES = [
  'groq',
  'elevenlabs',
  'deepgram',
  'openai',
  'deepinfra',
] as const satisfies readonly DirectSttEngine[];
export const CLOUD_TTS_ENGINES = [
  'elevenlabs',
  'openai',
  'gemini',
  'deepgram',
  'deepinfra',
  'cartesia',
  'google-neural2',
  'google-chirp3',
] as const satisfies readonly DirectTtsEngine[];
export type CloudSttEngine = (typeof CLOUD_STT_ENGINES)[number];
/**
 * Engines that hear the call as a stream and end each turn themselves (spec/07 §
 * Direct calls): no VAD, Smart Turn or quiet timer, and no per-utterance request.
 */
export const STREAMING_STT_ENGINES = [
  'deepgram-flux',
] as const satisfies readonly DirectSttEngine[];
export type StreamingSttEngine = (typeof STREAMING_STT_ENGINES)[number];
export function isStreamingStt(engine: string): engine is StreamingSttEngine {
  return (STREAMING_STT_ENGINES as readonly string[]).includes(engine);
}
/** Flux's models; English is the default and the cheaper. */
export const FLUX_STT_MODELS = ['flux-general-en', 'flux-general-multi'] as const;
export type CloudTtsEngine = (typeof CLOUD_TTS_ENGINES)[number];

export const STT_ENGINE_LABEL: Record<DirectSttEngine, string> = {
  parakeet: 'Parakeet',
  android: 'Android',
  groq: 'Groq Whisper',
  elevenlabs: 'ElevenLabs Scribe',
  deepgram: 'Deepgram',
  openai: 'OpenAI',
  deepinfra: 'DeepInfra',
  'deepgram-flux': 'Deepgram Flux',
};
export const TTS_ENGINE_LABEL: Record<DirectTtsEngine, string> = {
  kokoro: 'Kokoro',
  android: 'Android',
  elevenlabs: 'ElevenLabs',
  openai: 'OpenAI',
  gemini: TTS_BACKEND_LABEL.gemini,
  deepgram: TTS_BACKEND_LABEL.deepgram,
  deepinfra: TTS_BACKEND_LABEL.deepinfra,
  cartesia: TTS_BACKEND_LABEL.cartesia,
  'google-neural2': TTS_BACKEND_LABEL['google-neural2'],
  'google-chirp3': TTS_BACKEND_LABEL['google-chirp3'],
};

/**
 * The cloud engines that are one of the host's own speech engines: each has
 * one fixed model (the engine's own), its voices are the list the host read
 * from the provider (`host.ttsVoices`), and its key is the provider's.
 * DeepInfra is not one: its models are the provider's list, like ElevenLabs'.
 */
export const HOST_TTS_ENGINES = [
  'gemini',
  'deepgram',
  'cartesia',
  'google-neural2',
  'google-chirp3',
] as const satisfies readonly CloudTtsEngine[];
export type HostTtsEngine = (typeof HOST_TTS_ENGINES)[number];
export function isHostTtsEngine(engine: string): engine is HostTtsEngine {
  return (HOST_TTS_ENGINES as readonly string[]).includes(engine);
}

/** The one model each host engine speaks with (the host's own constant for it; a test keeps them equal). */
export const HOST_TTS_MODEL: Record<HostTtsEngine, string> = {
  gemini: 'gemini-3.8-flash-tts',
  deepgram: 'aura-2',
  cartesia: 'sonic-3.6',
  'google-neural2': 'Neural2',
  'google-chirp3': 'Chirp3-HD',
};

/**
 * `listProblem`: a cloud engine whose models (and voices) could not be read
 * from its provider says why — the read failed, or no host has read it yet —
 * and its lists are empty. Never a list built in instead.
 */
const ReportedStt = z
  .object({
    engine: DirectSttEngine,
    where: SpeechEngineWhere,
    models: z.array(z.string().min(1)),
    listProblem: z.string().min(1).optional(),
  })
  .strict();
const ReportedTts = z
  .object({
    engine: DirectTtsEngine,
    where: SpeechEngineWhere,
    models: z.array(z.string().min(1)),
    voices: z.array(z.string().min(1)),
    /** Voices that depend on the model chosen (DeepInfra), by model; a model not named here speaks in `voices`. */
    voicesByModel: z.record(z.string().min(1), z.array(z.string().min(1))).optional(),
    /** The provider's name for a voice, where it has one that is not the id. */
    voiceNames: z.record(z.string().min(1), z.string().min(1)).optional(),
    listProblem: z.string().min(1).optional(),
  })
  .strict();
export type ReportedSttEngine = z.infer<typeof ReportedStt>;
export type ReportedTtsEngine = z.infer<typeof ReportedTts>;

/** `surface.speech_engines` body: what this surface can run for a direct call. */
export const SpeechEngineReport = z
  .object({
    stt: z.array(ReportedStt),
    tts: z.array(ReportedTts),
  })
  .strict();
export type SpeechEngineReport = z.infer<typeof SpeechEngineReport>;

/** Deepgram has no model list to read: it transcribes a clip with one model. */
export const DEEPGRAM_STT_MODEL = 'nova-3';
/** Which provider's read lists each cloud engine's models (spec/07 § Direct calls). */
const STT_PROVIDER: Record<Exclude<CloudSttEngine, 'deepgram'>, CatalogProvider> = {
  groq: 'groq',
  elevenlabs: 'elevenlabs',
  openai: 'openai',
  deepinfra: 'deepinfra',
};
const TTS_PROVIDER: Record<'elevenlabs' | 'openai' | 'deepinfra', CatalogProvider> = {
  elevenlabs: 'elevenlabs',
  openai: 'openai',
  deepinfra: 'deepinfra',
};

/** The provider whose list a step's engine offers, or null for an on-device engine. */
export function listProviderOf(
  step: 'stt' | 'tts',
  engine: DirectSttEngine | DirectTtsEngine,
): CatalogProvider | null {
  const table: Record<string, CatalogProvider> = step === 'stt' ? STT_PROVIDER : TTS_PROVIDER;
  return table[engine] ?? null;
}

/**
 * The cloud engines the account can use: those it holds a key for (set once in
 * Settings → Connected services and held by every host). Models and voices come from the provider's own
 * lists as a host read them (`voiceCatalog`, the same read the voice agent's
 * Settings use): ElevenLabs' and OpenAI's speech models, ElevenLabs' voices,
 * OpenAI's documented speech voices, Groq's and Scribe's transcription models.
 * A list that has not been read, or whose read failed, is empty and says why.
 */
export function cloudSpeechEnginesFromHosts(
  hosts: readonly CatalogHost[],
  accountKeys: VoiceKeys,
): SpeechEngineReport {
  const read = (provider: CatalogProvider) => {
    const view = voiceCatalogView(provider, hosts, accountKeys);
    if (view.state === 'ready') return { entry: view.entry };
    return {
      entry: undefined,
      listProblem:
        view.state === 'failed'
          ? `the model list could not be read (${view.message})`
          : 'the model list has not been read yet',
    };
  };
  const ids = (items: readonly { id: string }[] | undefined): string[] =>
    (items ?? []).map((i) => i.id);
  const named = (items: readonly { id: string; label: string }[] | undefined) =>
    Object.fromEntries((items ?? []).filter((i) => i.label !== i.id).map((i) => [i.id, i.label]));
  const stt: ReportedSttEngine[] = [];
  const tts: ReportedTtsEngine[] = [];
  for (const engine of CLOUD_STT_ENGINES) {
    if (engine === 'deepgram') {
      if (accountKeys.deepgram === true) {
        stt.push({ engine, where: 'cloud', models: [DEEPGRAM_STT_MODEL] });
      }
      continue;
    }
    if (accountKeys[engine] !== true) continue;
    const r = read(STT_PROVIDER[engine]);
    // OpenAI's transcription models arrive with the model list read by a host that
    // knows them. A host that predates this lists none and cannot transcribe for
    // the engine, so it is not offered until a host that can has read its list.
    if (engine === 'openai' && r.entry !== undefined && r.entry.transcriptionModels === undefined) {
      continue;
    }
    stt.push({
      engine,
      where: 'cloud',
      models: ids(r.entry?.transcriptionModels),
      ...(r.listProblem ? { listProblem: r.listProblem } : {}),
    });
  }
  // Flux rides the same Deepgram key and has a fixed model list, like nova-3.
  if (accountKeys.deepgram === true) {
    stt.push({ engine: 'deepgram-flux', where: 'cloud', models: [...FLUX_STT_MODELS] });
  }
  for (const engine of CLOUD_TTS_ENGINES) {
    if (isHostTtsEngine(engine)) {
      if (accountKeys[TTS_BACKEND_PROVIDER[engine]] !== true) continue;
      const list = hostEngineVoices(engine, hosts);
      tts.push({
        engine,
        where: 'cloud',
        models: [HOST_TTS_MODEL[engine]],
        voices: list.voices,
        voiceNames: list.names,
        ...(list.problem ? { listProblem: list.problem } : {}),
      });
      continue;
    }
    if (accountKeys[engine] !== true) continue;
    const r = read(TTS_PROVIDER[engine]);
    if (engine === 'deepinfra') {
      const models = ids(r.entry?.speechModels);
      const cloned = hostEngineVoices(engine, hosts, (v) => v.category === 'cloned');
      const problem = r.listProblem ?? cloned.problem;
      tts.push({
        engine,
        where: 'cloud',
        models,
        voices: deepinfraVoicesFor('', cloned.voices),
        voicesByModel: Object.fromEntries(
          models.map((m) => [m, deepinfraVoicesFor(m, cloned.voices)]),
        ),
        voiceNames: cloned.names,
        ...(problem ? { listProblem: problem } : {}),
      });
      continue;
    }
    tts.push({
      engine,
      where: 'cloud',
      models: ids(r.entry?.speechModels),
      voices: ids(engine === 'openai' ? r.entry?.speechVoices : r.entry?.voices),
      voiceNames: named(engine === 'openai' ? undefined : r.entry?.voices),
      ...(r.listProblem ? { listProblem: r.listProblem } : {}),
    });
  }
  return { stt, tts };
}

/** The voices an engine speaks in with `model`: those that depend on the model (DeepInfra), else the engine's. */
export function voicesFor(
  tts: Pick<ReportedTtsEngine, 'voices' | 'voicesByModel'>,
  model: string | undefined,
): string[] {
  return (model === undefined ? undefined : tts.voicesByModel?.[model]) ?? tts.voices;
}

/**
 * The voices a host engine offers, as the freshest online host that read them
 * reports (`host.ttsVoices`). With no read, or only failed reads, the list is
 * empty and says why.
 */
function hostEngineVoices(
  engine: HostTtsEngine | 'deepinfra',
  hosts: readonly CatalogHost[],
  only: (voice: TtsVoice) => boolean = () => true,
): { voices: string[]; names: Record<string, string>; problem?: string } {
  const reads = [...hosts]
    .sort((a, b) => Number(b.online) - Number(a.online))
    .flatMap((h) => {
      const r = h.ttsVoices?.[engine];
      return r ? [{ h, r }] : [];
    });
  const ok = reads.find((x) => 'voices' in x.r);
  if (ok && 'voices' in ok.r) {
    const voices = ok.r.voices.filter(only);
    return {
      voices: voices.map((v) => v.id),
      names: Object.fromEntries(voices.filter((v) => v.name !== v.id).map((v) => [v.id, v.name])),
    };
  }
  const failed = reads[0];
  if (failed && 'error' in failed.r) {
    return {
      voices: [],
      names: {},
      problem: `the voice list could not be read (${failed.h.hostName}: ${failed.r.error})`,
    };
  }
  return { voices: [], names: {}, problem: 'the voice list has not been read yet' };
}

/**
 * How the reply sounds, resolved for a call: the engine's controls (stored or
 * default) and the voice's tone. What a host's cloud speech is sent.
 */
export const DirectTtsSound = z
  .object({
    /** ElevenLabs, OpenAI: raw text, into the engine's instructions as written. */
    tone: z.string().max(2000).optional(),
    stability: z.number().min(0).max(1).optional(),
    similarity: z.number().min(0).max(1).optional(),
    style: z.number().min(0).max(1).optional(),
    speed: z.number().min(0.25).max(4).optional(),
  })
  .strict();
export type DirectTtsSound = z.infer<typeof DirectTtsSound>;

const tone = { kind: 'tone', key: 'tone', label: 'Tone' } as const;
const slower = { low: 'Slower', high: 'Faster', suffix: '×' } as const;

/**
 * Each text to speech engine's "how it sounds" controls (spec/07 § Direct
 * calls), in the same form as the voice agent's (voiceEngines.ts), so one
 * renderer draws both. Tone is kept per voice (`voiceTones`).
 */
function noControls<K extends CloudTtsEngine>(ids: readonly K[]): Record<K, VoiceEngine> {
  return Object.fromEntries(
    ids.map((id) => [id, { id, label: TTS_ENGINE_LABEL[id], controls: [] }]),
  ) as unknown as Record<K, VoiceEngine>;
}

export const DIRECT_TTS_ENGINES: Record<DirectTtsEngine, VoiceEngine> = {
  // The host's own engines take no controls: they speak in their voice as the provider offers it.
  ...noControls([...HOST_TTS_ENGINES, 'deepinfra'] as const),
  elevenlabs: {
    id: 'elevenlabs',
    label: TTS_ENGINE_LABEL.elevenlabs,
    controls: [
      tone,
      {
        kind: 'slider',
        key: 'stability',
        label: 'Stability',
        default: 0.7,
        min: 0,
        max: 1,
        step: 0.05,
        low: 'Expressive',
        high: 'Steady',
      },
      {
        kind: 'slider',
        key: 'similarity',
        label: 'Similarity',
        default: 0.8,
        min: 0,
        max: 1,
        step: 0.05,
      },
      { kind: 'slider', key: 'style', label: 'Style', default: 0, min: 0, max: 1, step: 0.05 },
      {
        kind: 'slider',
        key: 'speed',
        label: 'Speed',
        default: 0.95,
        min: 0.7,
        max: 1.2,
        step: 0.05,
        ...slower,
      },
    ],
  },
  openai: {
    id: 'openai',
    label: TTS_ENGINE_LABEL.openai,
    controls: [
      tone,
      {
        kind: 'slider',
        key: 'speed',
        label: 'Speed',
        default: 1,
        min: 0.25,
        max: 4,
        step: 0.05,
        ...slower,
      },
    ],
  },
  kokoro: {
    id: 'kokoro',
    label: TTS_ENGINE_LABEL.kokoro,
    controls: [
      {
        kind: 'slider',
        key: 'speed',
        label: 'Speed',
        default: 1,
        min: 0.5,
        max: 2,
        step: 0.05,
        ...slower,
      },
    ],
  },
  android: { id: 'android', label: TTS_ENGINE_LABEL.android, controls: [] },
};

/**
 * What each step of a direct call runs on: `device` is whichever engine the
 * calling device has of its own (Parakeet or Android's recogniser; Kokoro or
 * Android's voices), with its own model and voice; the rest are cloud
 * engines, the same on every device.
 */
// Open: this list grows, and an older reader must not refuse a frame using a new value
// (spec/03 § Forward compatibility).
export const DirectSttChoice = openEnum(
  ['device', ...CLOUD_STT_ENGINES, ...STREAMING_STT_ENGINES],
  {
    // A device engine by name is not a choice: On device is.
    refuse: ['parakeet', 'android'],
  },
);
/** A value this build knows. A decoded one may also be `UnknownEnumValue`. */
export type DirectSttChoice = (typeof DirectSttChoice.options)[number];
// Open: the account's choice is written by whichever build the user picked it
// on, and an older one must still read the setup (spec/03 § Forward compatibility).
export const DirectTtsChoice = openEnum(['device', ...CLOUD_TTS_ENGINES], {
  // A device engine by name is not a choice: On device is.
  refuse: ['kokoro', 'android'],
});
/** A choice this build knows. A decoded value may also be `UnknownEnumValue`. */
export type DirectTtsChoice = (typeof DirectTtsChoice.options)[number];

export const ON_DEVICE_LABEL = 'On device';
const sttChoiceLabel = (c: DirectSttChoice): string =>
  c === 'device' ? ON_DEVICE_LABEL : STT_ENGINE_LABEL[c];
const ttsChoiceLabel = (c: DirectTtsChoice): string =>
  c === 'device' ? ON_DEVICE_LABEL : TTS_ENGINE_LABEL[c];

/**
 * The account's one direct-call setup (`directCall`), used by every device. A
 * cloud step carries its model (and voice); an on-device step carries none,
 * since each device runs its own.
 */
export const DirectCallSetup = z
  .object({
    stt: z.object({ engine: DirectSttChoice, model: z.string().min(1).optional() }).strict(),
    tts: z
      .object({
        engine: DirectTtsChoice,
        model: z.string().min(1).optional(),
        voice: z.string().min(1).optional(),
        /** A cloud engine's own controls (`DIRECT_TTS_ENGINES`); tone is per voice, in `voiceTones`. */
        sound: SoundValues.optional(),
      })
      .strict()
      .superRefine((tts, ctx) => {
        if (tts.engine === 'device') {
          if (tts.model || tts.voice || tts.sound)
            ctx.addIssue({
              code: 'custom',
              message: 'an on-device step has no model, voice or sound',
            });
          return;
        }
        // An engine from a newer build: its controls are that build's to check.
        if (!DirectTtsEngine.isKnown(tts.engine)) return;
        const problem = soundProblem(DIRECT_TTS_ENGINES[tts.engine], tts.sound ?? {});
        if (problem) ctx.addIssue({ code: 'custom', path: ['sound'], message: problem });
      })
      /** Absent until chosen: a setup is saved one step at a time in Settings. */
      .optional(),
  })
  .strict();
export type DirectCallSetup = z.infer<typeof DirectCallSetup>;

/** The setup a direct call runs on, every part resolved. */
export interface ResolvedDirectCall {
  stt: { engine: DirectSttEngine; where: SpeechEngineWhere; model: string };
  tts: {
    engine: DirectTtsEngine;
    where: SpeechEngineWhere;
    model: string;
    voice: string | undefined;
    sound: DirectTtsSound;
  };
}

export const NO_SPEECH_ENGINE = 'No speech engine';
/** The account has not picked its direct-call setup yet, or not every step. */
export const NOT_SET_UP = 'Pick what direct calls use in Settings → Voice calls → Direct calls.';

/**
 * `settings`: the fix is a choice in Settings → Voice calls → Direct calls, so
 * a call that cannot start opens it rather than only saying no.
 */
export type DirectCallResolution =
  | { ok: true; call: ResolvedDirectCall }
  | { ok: false; reason: string; settings: boolean };

export interface DirectEngines {
  hearing: string;
  voice: string;
}

/** The engines a call hears and speaks with, as the call bar's detail names them. */
export function directCallEngines(call: {
  stt: { engine: Open<DirectSttEngine> };
  tts: { engine: Open<DirectTtsEngine> };
}): DirectEngines {
  return { hearing: sttEngineLabel(call.stt.engine), voice: ttsEngineLabel(call.tts.engine) };
}

/** The one-line summary Settings shows (`Parakeet · Kokoro voice`). */
export function directCallSummary(call: {
  stt: { engine: Open<DirectSttEngine> };
  tts: { engine: Open<DirectTtsEngine> };
}): string {
  const { hearing, voice } = directCallEngines(call);
  return `${hearing} · ${voice} voice`;
}

/** The label for a decoded engine, which may be one a newer build added: shown as itself. */
export function sttEngineLabel(engine: Open<DirectSttEngine>): string {
  return DirectSttEngine.isKnown(engine)
    ? STT_ENGINE_LABEL[engine]
    : `${engine} (update this app to use it)`;
}

/** The label for a decoded engine, which may be one a newer build added: shown as itself. */
export function ttsEngineLabel(engine: Open<DirectTtsEngine>): string {
  return DirectTtsEngine.isKnown(engine)
    ? TTS_ENGINE_LABEL[engine]
    : `${engine} (update this app to use it)`;
}

/**
 * What a direct call from this device runs on: the account's setup, with an
 * on-device step on this device's own engine (its model and its voice). A
 * device that reports no engine at all has `No speech engine`. A setup not
 * picked, or a step this device cannot run, is refused with what to change and
 * `settings` set — never swapped for something else.
 */
export function resolveDirectCall(
  report: SpeechEngineReport,
  setup: DirectCallSetup | undefined,
  tones: VoiceTones,
): DirectCallResolution {
  const no = (reason: string) => ({ ok: false as const, reason, settings: true });
  if (report.stt.length === 0 || report.tts.length === 0) {
    return { ok: false, reason: NO_SPEECH_ENGINE, settings: false };
  }
  if (setup === undefined || setup.tts === undefined) return no(NOT_SET_UP);
  const fix = 'Change it in Settings → Voice calls → Direct calls.';
  // A setup picked on a newer build can name an engine this one has never heard
  // of. Nothing here can run it, and no other engine is the one picked.
  const pickedStt = setup.stt.engine;
  if (pickedStt !== 'device' && !DirectSttEngine.isKnown(pickedStt)) {
    return {
      ok: false,
      reason: `Direct calls are set to hear you with ${pickedStt}, which this version of the app does not know. Update the app to use it.`,
      settings: false,
    };
  }
  // Known from here: the check above returned for anything else.
  const chosenStt = pickedStt as DirectSttEngine | 'device';
  const reportedStt = report.stt.filter(
    (e): e is Omit<ReportedSttEngine, 'engine'> & { engine: DirectSttEngine } =>
      DirectSttEngine.isKnown(e.engine),
  );
  const picked = setup.tts.engine;
  if (picked !== 'device' && !DirectTtsEngine.isKnown(picked)) {
    return {
      ok: false,
      reason: `Direct calls are set to speak with ${picked}, which this version of the app does not know. Update the app to use it.`,
      settings: false,
    };
  }
  // Known from here: the check above returned for anything else.
  const chosenTts = picked as DirectTtsEngine | 'device';
  // Engines a newer host offers that this build does not know cannot be used here.
  const reportedTts = report.tts.filter(
    (e): e is Omit<ReportedTtsEngine, 'engine'> & { engine: DirectTtsEngine } =>
      DirectTtsEngine.isKnown(e.engine),
  );
  const pick = <E extends { where: SpeechEngineWhere; engine: string }>(
    xs: E[],
    choice: string,
  ): E | undefined =>
    choice === 'device'
      ? xs.find((e) => e.where === 'device')
      : xs.find((e) => e.engine === choice);
  // What this device can use instead, so the refusal names a way forward.
  const usable = (labels: string[]) => {
    const unique = [...new Set(labels)];
    if (unique.length === 0) return '';
    const last = unique.pop()!;
    return ` This device can use ${unique.length > 0 ? `${unique.join(', ')} or ${last}` : last}.`;
  };
  const stt = pick(reportedStt, chosenStt);
  if (!stt) {
    const instead = usable(reportedStt.map((e) => STT_ENGINE_LABEL[e.engine]));
    return no(
      chosenStt === 'device'
        ? `Direct calls are set to hear you with this device's own speech to text, and none is installed here.${instead} ${fix}`
        : `Direct calls are set to hear you with ${STT_ENGINE_LABEL[chosenStt]}, and no host has a key for it.${instead} ${fix}`,
    );
  }
  const tts = pick(reportedTts, chosenTts);
  if (!tts) {
    const instead = usable(reportedTts.map((e) => TTS_ENGINE_LABEL[e.engine]));
    return no(
      chosenTts === 'device'
        ? `Direct calls are set to speak with this device's own voice, and none is installed here.${instead} ${fix}`
        : `Direct calls are set to speak with ${TTS_ENGINE_LABEL[chosenTts]}, and no host has a key for it.${instead} ${fix}`,
    );
  }
  for (const [e, label] of [
    [stt, STT_ENGINE_LABEL[stt.engine]],
    [tts, TTS_ENGINE_LABEL[tts.engine]],
  ] as const) {
    if (e.listProblem) return no(`${label}: ${e.listProblem}.`);
  }
  // On device: the device's own model and voice. Cloud: the ones picked.
  const onDevice = (step: 'stt' | 'tts') => setup[step]!.engine === 'device';
  const sttModel = onDevice('stt') ? stt.models[0] : setup.stt.model;
  const ttsModel = onDevice('tts') ? tts.models[0] : setup.tts.model;
  const voice = onDevice('tts') ? tts.voices[0] : setup.tts.voice;
  if (sttModel === undefined || ttsModel === undefined) {
    if (onDevice(sttModel === undefined ? 'stt' : 'tts')) {
      const label =
        sttModel === undefined ? STT_ENGINE_LABEL[stt.engine] : TTS_ENGINE_LABEL[tts.engine];
      return no(`${label} on this device has no model. ${fix}`);
    }
    return no(NOT_SET_UP);
  }
  const ttsVoices = voicesFor(tts, ttsModel);
  if (voice === undefined && ttsVoices.length > 0) return no(NOT_SET_UP);
  for (const [model, models, label] of [
    [sttModel, stt.models, STT_ENGINE_LABEL[stt.engine]],
    [ttsModel, tts.models, TTS_ENGINE_LABEL[tts.engine]],
  ] as const) {
    if (!models.includes(model)) return no(`${label} no longer has the model ${model}. ${fix}`);
  }
  if (voice !== undefined && !ttsVoices.includes(voice)) {
    return no(`${TTS_ENGINE_LABEL[tts.engine]} no longer has the voice ${voice}. ${fix}`);
  }
  if (tts.where === 'cloud' && voice === undefined) {
    return no(`${TTS_ENGINE_LABEL[tts.engine]} has no voice to speak with. ${fix}`);
  }
  const toneText = toneFor(tones, tts.engine, voice);
  const sound = {
    ...soundValues(DIRECT_TTS_ENGINES[tts.engine], onDevice('tts') ? {} : (setup.tts.sound ?? {})),
    ...(toneText !== undefined ? { tone: toneText } : {}),
  } as DirectTtsSound;
  return {
    ok: true,
    call: {
      stt: { engine: stt.engine, where: stt.where, model: sttModel },
      tts: { engine: tts.engine, where: tts.where, model: ttsModel, voice, sound },
    },
  };
}

/** A piece read aloud, and where in the reply's own text its first sentence starts. */
export interface SpeakablePiece {
  text: string;
  start: number;
}

const FENCE_LINE = /^\s{0,3}(```|~~~)/;

/**
 * The reply's text in the units it is read in, each with where it starts: a
 * sentence (a heading or a list item is one), or a whole block (a code block,
 * a run of lines holding a table) that the skip list reads as one.
 */
function speakableUnits(markdown: string): SpeakablePiece[] {
  const lines: { text: string; at: number }[] = [];
  let at = 0;
  for (const text of markdown.split('\n')) {
    lines.push({ text, at });
    at += text.length + 1;
  }
  const units: SpeakablePiece[] = [];
  const block = (from: number, to: number): void => {
    const first = lines[from]!;
    const text = speakableText(
      lines
        .slice(from, to)
        .map((l) => l.text)
        .join('\n'),
    );
    if (text !== '') units.push({ text: text.replace(/\s+/g, ' '), start: first.at });
  };
  for (let i = 0; i < lines.length; ) {
    const line = lines[i]!;
    const fence = FENCE_LINE.exec(line.text);
    if (fence !== null) {
      let j = i + 1;
      while (j < lines.length && !lines[j]!.text.trimStart().startsWith(fence[1]!)) j++;
      block(i, Math.min(j + 1, lines.length));
      i = j + 1;
      continue;
    }
    if (line.text.includes('|')) {
      let j = i + 1;
      while (j < lines.length && lines[j]!.text.includes('|')) j++;
      block(i, j);
      i = j;
      continue;
    }
    // A list marker is not a sentence end: sentences are found after it.
    const marker = /^\s*(?:[-*+]|\d+[.)])\s+/.exec(line.text)?.[0].length ?? 0;
    let from = 0;
    const ends = [...line.text.slice(marker).matchAll(/[.!?]["')\]]*\s+/g)].map(
      (m) => marker + m.index + m[0].length,
    );
    for (const end of [...ends, line.text.length]) {
      const piece = line.text.slice(from, end);
      const text = speakableText(piece).replace(/\s+/g, ' ');
      const lead = piece.length - piece.trimStart().length;
      if (text !== '') units.push({ text, start: line.at + from + lead });
      from = end;
    }
    i++;
  }
  return units;
}

/**
 * Cut a reply into the pieces read aloud one after another, so the first
 * sentence plays while the next is being made, each with where it starts in the
 * reply's text (so a call moved mid-reply can say again the sentence it was in).
 * What is read is `speakableText`: the skip list (code blocks, tables, link
 * targets, bare URLs…) is dropped.
 */
export function speakablePiecesAt(markdown: string): SpeakablePiece[] {
  const pieces: SpeakablePiece[] = [];
  let cur: SpeakablePiece | null = null;
  for (const u of speakableUnits(markdown)) {
    // Join very short sentences so each request carries enough to sound natural.
    if (
      cur !== null &&
      (cur.text.length < 40 || u.text.length < 12) &&
      cur.text.length + u.text.length < 300
    ) {
      cur = { text: `${cur.text} ${u.text}`, start: cur.start };
    } else {
      if (cur !== null) pieces.push(cur);
      cur = u;
    }
  }
  if (cur !== null) pieces.push(cur);
  return pieces;
}

/** The pieces' text alone (`speakablePiecesAt`). */
export function speakablePieces(markdown: string): string[] {
  return speakablePiecesAt(markdown).map((p) => p.text);
}

/**
 * How much of a reply that is still arriving can be read aloud now: the end of
 * its last whole sentence or line. Text after it may still change (a sentence
 * half written, a code fence not yet closed), so it waits for more. A numbered
 * list's `1.` is a marker, not the end of a sentence.
 */
export function completeSentencesEnd(raw: string): number {
  const fence = raw.search(/```(?![\s\S]*```)/);
  const fenceOpen = (raw.match(/```/g)?.length ?? 0) % 2 === 1;
  const limit = fenceOpen && fence >= 0 ? fence : raw.length;
  const head = raw.slice(0, limit);
  let end = 0;
  for (const m of head.matchAll(/[.!?]["')\]]*\s|\n/g)) {
    const at = m.index!;
    if (m[0] !== '\n') {
      const lineStart = head.lastIndexOf('\n', at) + 1;
      if (/^\s*\d+$/.test(head.slice(lineStart, at))) continue;
    }
    end = at + m[0].length;
  }
  return end;
}

/** A device's on-device engines and the account's cloud engines, as one report. */
export function mergeSpeechEngines(
  device: SpeechEngineReport,
  cloud: SpeechEngineReport,
): SpeechEngineReport {
  return { stt: [...device.stt, ...cloud.stt], tts: [...device.tts, ...cloud.tts] };
}

export interface SpeechEngineReporter {
  /** Send the report now, changed or not (a fresh connection). */
  report(): void;
  /** Send it if it has changed (a host gained a key, a model was downloaded). */
  refresh(): void;
  stop(): void;
}

/**
 * Reports a surface's speech engines to the server (spec/05 § Speech engines):
 * on every connect, and whenever they change. The same on every surface; each
 * supplies how to read its engines, how to send, and when its hosts change.
 */
export function createSpeechEngineReporter(deps: {
  read: () => Promise<SpeechEngineReport>;
  send: (e: { type: 'surface.speech_engines' } & SpeechEngineReport) => void;
  onHostsChange: (cb: () => void) => () => void;
  onError: (e: unknown) => void;
}): SpeechEngineReporter {
  let last: string | null = null;
  let stopped = false;
  const run = (force: boolean): void => {
    deps.read().then((r) => {
      const key = JSON.stringify(r);
      if (stopped || (!force && key === last)) return;
      last = key;
      deps.send({ type: 'surface.speech_engines', stt: r.stt, tts: r.tts });
    }, deps.onError);
  };
  const unsub = deps.onHostsChange(() => run(false));
  return {
    report: () => run(true),
    refresh: () => run(false),
    stop: () => {
      stopped = true;
      unsub();
    },
  };
}

// --- Settings → Voice calls → Direct calls (spec/14 § Voice) ---------------

/** A choice Settings offers: On device, or a cloud engine. */
export interface DirectEngineOption<E extends string> {
  engine: E;
  label: string;
  where: SpeechEngineWhere;
}

/** Each step of the account's setup: what it offers and what is chosen now. */
export interface DirectCallSteps {
  stt: {
    options: DirectEngineOption<DirectSttChoice>[];
    /** Open: a setup picked on a newer build can name an engine this one does not offer. */
    engine: Open<DirectSttChoice> | undefined;
  };
  /** A cloud engine's models; empty and not asked for on device. */
  sttModel: { options: string[]; value: string | undefined };
  tts: {
    options: DirectEngineOption<DirectTtsChoice>[];
    /** Open: a setup picked on a newer build can name an engine this one does not offer. */
    engine: Open<DirectTtsChoice> | undefined;
  };
  ttsModel: { options: string[]; value: string | undefined };
  voice: {
    options: string[];
    /** Each model's own voices, where they depend on it (DeepInfra). */
    byModel: Record<string, string[]> | undefined;
    value: string | undefined;
    names: Record<string, string>;
  };
  /** The stored sound of the chosen cloud engine (defaults are the description's). */
  sound: SoundValues;
  /** What this device's calls run on (`Parakeet → ElevenLabs`), or `Set up`. */
  summary: string;
  /** Why this device cannot run the setup, or undefined. */
  problem: string | undefined;
}

/**
 * What Settings shows: the account's one setup, offering On device and every
 * cloud engine the account has a key for, checked against the device Settings
 * is open on (`report`: its own engines and the account's cloud ones).
 */
export function directCallSteps(
  report: SpeechEngineReport,
  setup: DirectCallSetup | undefined,
  tones: VoiceTones,
): DirectCallSteps {
  const resolved = resolveDirectCall(report, setup, tones);
  const sttEngine = setup?.stt.engine;
  const ttsEngine = setup?.tts?.engine;
  const stt = report.stt.find((e) => e.where === 'cloud' && e.engine === sttEngine);
  const tts = report.tts.find((e) => e.where === 'cloud' && e.engine === ttsEngine);
  const device = { where: 'device' as const };
  return {
    stt: {
      options: [
        { engine: 'device', label: ON_DEVICE_LABEL, ...device },
        ...report.stt
          .filter((e) => e.where === 'cloud')
          // An engine a newer host offers that this build does not know cannot be picked here.
          .flatMap((e) =>
            DirectSttChoice.isKnown(e.engine)
              ? [{ engine: e.engine, label: sttChoiceLabel(e.engine), where: 'cloud' as const }]
              : [],
          ),
      ],
      engine: sttEngine,
    },
    sttModel: { options: stt?.models ?? [], value: setup?.stt.model },
    tts: {
      options: [
        { engine: 'device', label: ON_DEVICE_LABEL, ...device },
        ...report.tts
          .filter((e) => e.where === 'cloud')
          // An engine a newer host offers that this build does not know cannot be picked here.
          .flatMap((e) =>
            DirectTtsChoice.isKnown(e.engine)
              ? [{ engine: e.engine, label: ttsChoiceLabel(e.engine), where: 'cloud' as const }]
              : [],
          ),
      ],
      engine: ttsEngine,
    },
    ttsModel: { options: tts?.models ?? [], value: setup?.tts?.model },
    voice: {
      options: tts ? voicesFor(tts, setup?.tts?.model) : [],
      byModel: tts?.voicesByModel,
      value: setup?.tts?.voice,
      names: tts?.voiceNames ?? {},
    },
    sound: setup?.tts?.sound ?? {},
    summary: resolved.ok ? directCallSummary(resolved.call) : 'Set up',
    // A list that could not be read is shown at its step (Settings' list line), not again here.
    problem:
      !resolved.ok &&
      resolved.reason !== NOT_SET_UP &&
      stt?.listProblem === undefined &&
      tts?.listProblem === undefined
        ? resolved.reason
        : undefined,
  };
}

export type DirectCallChange =
  | { step: 'stt'; engine: DirectSttChoice }
  | { step: 'sttModel'; model: string }
  | { step: 'tts'; engine: DirectTtsChoice }
  | { step: 'ttsModel'; model: string }
  | { step: 'voice'; voice: string }
  | { step: 'sound'; sound: SoundValues };

/**
 * The setup one change in Settings makes. A changed engine's model, voice and
 * sound start over (they belong to the engine), so they are chosen again
 * rather than carried across; the other step is kept.
 */
export function changeDirectCall(
  steps: DirectCallSteps,
  change: DirectCallChange,
): DirectCallSetup {
  if (change.step === 'stt') return withTts(steps, { engine: change.engine });
  const stt = {
    engine: steps.stt.engine!,
    ...(steps.sttModel.value ? { model: steps.sttModel.value } : {}),
  };
  if (change.step === 'sttModel') return withTts(steps, { ...stt, model: change.model });
  if (change.step === 'tts') return { stt, tts: { engine: change.engine } };
  const tts = {
    engine: steps.tts.engine!,
    ...(steps.ttsModel.value ? { model: steps.ttsModel.value } : {}),
    ...(steps.voice.value ? { voice: steps.voice.value } : {}),
    ...(Object.keys(steps.sound).length > 0 ? { sound: steps.sound } : {}),
  };
  if (change.step === 'ttsModel') {
    const { voice: kept, ...rest } = tts;
    const stays =
      kept !== undefined && (steps.voice.byModel?.[change.model] ?? [kept]).includes(kept);
    return { stt, tts: { ...rest, model: change.model, ...(stays ? { voice: kept } : {}) } };
  }
  if (change.step === 'voice') return { stt, tts: { ...tts, voice: change.voice } };
  return { stt, tts: { ...tts, sound: change.sound } };
}

/** The setup with `stt` and the text to speech already chosen, if any. */
function withTts(steps: DirectCallSteps, stt: DirectCallSetup['stt']): DirectCallSetup {
  if (steps.tts.engine === undefined) return { stt };
  return {
    stt,
    tts: {
      engine: steps.tts.engine,
      ...(steps.ttsModel.value ? { model: steps.ttsModel.value } : {}),
      ...(steps.voice.value ? { voice: steps.voice.value } : {}),
      ...(Object.keys(steps.sound).length > 0 ? { sound: steps.sound } : {}),
    },
  };
}

const KOKORO_ACCENT: Record<string, string> = {
  af: 'American F',
  am: 'American M',
  bf: 'British F',
  bm: 'British M',
};

/**
 * A Kokoro voice as people read it, from Kokoro's own id convention
 * (`af_heart` → `Heart (American F)`). An id outside the convention is shown
 * as it is.
 */
export function kokoroVoiceLabel(id: string): string {
  const m = /^([ab][fm])_(\w+)$/.exec(id);
  if (!m) return id;
  return `${m[2]!.charAt(0).toUpperCase()}${m[2]!.slice(1)} (${KOKORO_ACCENT[m[1]!]})`;
}

/** The voices the host's Kokoro speaks in (`kokoroVoice`), for a voice device answering directly. */
export const HOST_KOKORO_VOICES: readonly string[] = [
  'af_heart',
  'af_bella',
  'af_sky',
  'af_sarah',
  'af_nicole',
  'am_adam',
  'am_michael',
  'bf_emma',
  'bf_isabella',
  'bm_george',
  'bm_lewis',
];
