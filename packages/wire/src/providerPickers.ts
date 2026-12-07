// The one provider interface every picker reads (chats, dictation, meetings,
// speech in, speech out).
//
// A picker never keeps its own list of providers or their labels. It asks
// `pickerProviders(kind, filter)` and draws what comes back, so a provider
// added to its registry (PROVIDERS for chats, the engine enums for voice)
// shows up in every dropdown that should offer it, with the same name, and
// stays out of the ones that should not.
//
// Filters narrow a list to what the asking surface can actually run — a phone
// dictates with its own recogniser, a browser cannot carry Parakeet — so the
// rule lives here once instead of in each dropdown.

import { dictationEnginesFor, MeetingEngine, type AudioSurfaceKind } from './audio.js';
import type { PermissionMode } from './events.js';
import {
  CLOUD_STT_ENGINES,
  CLOUD_TTS_ENGINES,
  DirectSttEngine,
  DirectTtsEngine,
  STT_ENGINE_LABEL,
  TTS_ENGINE_LABEL,
} from './direct-call.js';
import { PROVIDERS, type ProviderDescriptor } from './providers.js';
import { SPEECH_TO_TEXT_LABEL, SpeechToTextEngine } from './speechToTextEngine.js';

export interface PickerOption<Id extends string = string> {
  id: Id;
  label: string;
}

/** How a dictation engine is named on every screen. */
export const DICTATION_ENGINE_LABEL = {
  local: 'Parakeet on this computer',
  device: 'Built-in speech',
  deepgram: 'Deepgram',
  elevenlabs: 'ElevenLabs Scribe',
  groq: 'Groq',
  host: 'Parakeet on host',
  whisper: 'Whisper on host',
} as const;
export type DictationEngineId = keyof typeof DICTATION_ENGINE_LABEL;

/** How a meeting engine is named on every screen. */
export const MEETING_ENGINE_LABEL: Record<MeetingEngine, string> = {
  local: 'Parakeet (free, on device)',
  elevenlabs: 'ElevenLabs',
  deepgram: 'Deepgram',
  assemblyai: 'AssemblyAI',
};

export interface PickerFilters {
  /** Chat providers: only those that can run this permission mode. */
  chat: { permissionMode?: PermissionMode; supportsEffort?: boolean };
  /** Dictation engines: only those this kind of device can run. */
  dictation: { surfaceKind?: AudioSurfaceKind };
  meeting: Record<string, never>;
  /** The engine that transcribes a turn-based call or tidies a phrase. */
  'speech-to-text': Record<string, never>;
  /** Direct-call speech in: `where` keeps device or cloud engines only. */
  'direct-stt': { where?: 'device' | 'cloud' };
  /** Direct-call speech out: `where` keeps device or cloud engines only. */
  'direct-tts': { where?: 'device' | 'cloud' };
}

export type PickerKind = keyof PickerFilters;

const CLOUD_STT: readonly string[] = CLOUD_STT_ENGINES;
const CLOUD_TTS: readonly string[] = CLOUD_TTS_ENGINES;

function chat(f: PickerFilters['chat']): PickerOption[] {
  return (PROVIDERS as readonly ProviderDescriptor[])
    .filter((p) => {
      if (f.supportsEffort !== undefined && p.supportsEffort !== f.supportsEffort) return false;
      if (f.permissionMode !== undefined) {
        return p.permissionModes === 'all' || p.permissionModes.includes(f.permissionMode);
      }
      return true;
    })
    .map((p) => ({ id: p.id, label: p.label }));
}

function byWhere(
  ids: readonly string[],
  cloud: readonly string[],
  where: 'device' | 'cloud' | undefined,
): string[] {
  if (where === undefined) return [...ids];
  return ids.filter((id) => cloud.includes(id) === (where === 'cloud'));
}

/** The providers a picker of this kind offers, in the order it draws them. */
export function pickerProviders<K extends PickerKind>(
  kind: K,
  filter?: PickerFilters[K],
): PickerOption[] {
  const f = (filter ?? {}) as PickerFilters[K];
  switch (kind) {
    case 'chat':
      return chat(f as PickerFilters['chat']);
    case 'dictation': {
      const { surfaceKind } = f as PickerFilters['dictation'];
      const ids: readonly DictationEngineId[] =
        surfaceKind === undefined
          ? (Object.keys(DICTATION_ENGINE_LABEL) as DictationEngineId[])
          : dictationEnginesFor(surfaceKind);
      return ids.map((id) => ({ id, label: DICTATION_ENGINE_LABEL[id] }));
    }
    case 'meeting':
      return MeetingEngine.options.map((id) => ({ id, label: MEETING_ENGINE_LABEL[id] }));
    case 'speech-to-text':
      return SpeechToTextEngine.options.map((id) => ({ id, label: SPEECH_TO_TEXT_LABEL[id] }));
    case 'direct-stt': {
      const { where } = f as PickerFilters['direct-stt'];
      return byWhere(DirectSttEngine.options, CLOUD_STT, where).map((id) => ({
        id,
        label: STT_ENGINE_LABEL[id as DirectSttEngine],
      }));
    }
    case 'direct-tts': {
      const { where } = f as PickerFilters['direct-tts'];
      return byWhere(DirectTtsEngine.options, CLOUD_TTS, where).map((id) => ({
        id,
        label: TTS_ENGINE_LABEL[id as DirectTtsEngine],
      }));
    }
    default:
      throw new Error(`unknown picker kind: ${String(kind)}`);
  }
}

/** The ids of {@link pickerProviders}, typed to the engine enum a picker writes. */
export function pickerIds<Id extends string>(options: readonly PickerOption[]): readonly Id[] {
  return options.map((o) => o.id as Id);
}

/** The labels of {@link pickerProviders}, keyed by id, for `Pills`-style controls. */
export function pickerLabels<Id extends string>(
  options: readonly PickerOption[],
): Record<Id, string> {
  return Object.fromEntries(options.map((o) => [o.id, o.label])) as Record<Id, string>;
}
