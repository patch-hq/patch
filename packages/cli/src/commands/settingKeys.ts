// The names `patch settings set` takes, and what each sets. Settings with a
// row in the Settings definition are named from it; the rest are listed here.

import { AUTO_JOB_SWITCHES, LimitBehaviour, TTS_VOICE_SETTING, TtsBackendId } from '@patch/wire';
import { SpeechToTextEngine } from '@patch/wire/audio';
import {
  SETTINGS,
  choice,
  isGeneric,
  number,
  text,
  toggle,
  type GenericEntry,
} from '@patch/wire/settings';

/** The small-job models: an ordered list, which the definition has no row kind for. */
export interface ListEntry {
  kind: 'list';
  path: 'smallJobModels';
}

export type CliEntry = GenericEntry | ListEntry;

const kebab = (s: string): string => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

const named = <V extends string>(values: readonly V[]) =>
  values.map((value) => ({ value, label: value }));

/** Settings that have no row on any page. */
const CLI_ONLY: Record<string, CliEntry> = {
  'developer-logging': toggle({
    path: 'developerLogging',
    label: 'Developer logging',
    default: false,
  }),
  'limit-behaviour': choice({
    path: 'limitBehaviour',
    label: 'Limit behaviour',
    options: named(LimitBehaviour.options),
  }),
  'speech-to-text': choice({
    path: 'voiceConfig.speechToText',
    label: 'Speech to text',
    options: named(SpeechToTextEngine.options),
  }),
  'dictation-tidy': toggle({ path: 'voiceConfig.dictation.tidy', label: 'Dictation tidy-up' }),
  'voice-match-threshold': number({ path: 'voiceMatchThreshold', label: 'Voice match threshold' }),
  'call-sound-volume': number({ path: 'callSoundVolume', label: 'Call sound volume', unit: '%' }),
  'direct-call-flux-eager-eot-threshold': number({
    path: 'directCallFluxEagerEotThreshold',
    label: 'Flux eager end of turn',
    default: null,
    off: { value: null, label: 'Off' },
  }),
  'elevenlabs-model': text({ path: 'elevenLabsModel', label: 'ElevenLabs model' }),
  'elevenlabs-speech-model': text({
    path: 'elevenLabsSpeechModel',
    label: 'ElevenLabs speech model',
  }),
  'meeting-transcription-model': text({
    path: 'meetingTranscriptionModel',
    label: 'Meeting transcription model',
  }),
  reach: choice({
    path: 'reach',
    label: 'Reach',
    options: named(['notify', 'auto-notify'] as const),
  }),
  'suppress-provider-switch-warning': toggle({
    path: 'suppressProviderSwitchWarning',
    label: 'Suppress provider-switch warning',
  }),
  'patch-mcp': toggle({ path: 'patchMcpEnabled', label: 'Patch tools server' }),
  'manager-folder': text({ path: 'managerFolder', label: 'Manager folder' }),
  'voice-app-address': text({ path: 'voiceAppAddress', label: 'Voice app address' }),
  'small-job-models': { kind: 'list', path: 'smallJobModels' },
  ...Object.fromEntries(
    TtsBackendId.options.map((engine) => [
      `${engine}-voice`,
      text({ path: TTS_VOICE_SETTING[engine], label: `${engine} voice` }),
    ]),
  ),
};

/** The CLI names that are not the kebab-case of their path, by path. */
const NAMES: Record<string, string> = {
  permissionModeDefault: 'permission-mode',
  autoUpdateHosts: 'auto-update',
  dictationPauseSeconds: 'dictation-pause',
  dictationTurnDetection: 'turn-detection',
  directCallMinSpeechMs: 'direct-call-min-speech',
  directCallInterruptMinSpeechMs: 'direct-call-interrupt-min-speech',
  directCallTurnEndQuietMs: 'direct-call-turn-end-quiet',
  directCallPauseMs: 'direct-call-pause',
  directCallFluxEotTimeoutMs: 'direct-call-flux-eot-timeout',
  harnessMemoryEnabled: 'memory',
  handsFreeFollowUpSeconds: 'hands-free-follow-up',
  callCostWarnUsd: 'call-cost-warn',
  managerWakeIntervalMinutes: 'manager-wake-interval',
  ...Object.fromEntries(AUTO_JOB_SWITCHES.map((j) => [`autoJobs.${j}`, `auto-job-${kebab(j)}`])),
};

/** Every setting `patch settings set` takes, by CLI name. */
export const CLI_SETTINGS: ReadonlyMap<string, CliEntry> = new Map<string, CliEntry>([
  ...Object.values(SETTINGS)
    .filter(isGeneric)
    .map((e): [string, CliEntry] => [NAMES[e.path] ?? kebab(e.path), e]),
  ...Object.entries(CLI_ONLY),
]);

/**
 * Names for settings the definition has retired. They keep working until the
 * fields go; deleting this table is the whole of that.
 */
export const RETIRED_SETTINGS: Record<string, { field: string; kind: 'switch' | 'text' }> = {
  'auto-resume': { field: 'autoResumeRateLimit', kind: 'switch' },
  'manager-prompt': { field: 'managerPrompt', kind: 'text' },
  'manager-voice-prompt': { field: 'managerVoicePrompt', kind: 'text' },
  'voice-instructions': { field: 'voiceInstructions', kind: 'text' },
  'voice-relay-handoff-answer': { field: 'voiceRelayHandoffAnswer', kind: 'text' },
  'voice-direct-call-reply': { field: 'voiceDirectCallReply', kind: 'text' },
  'voice-relay-chat-reply': { field: 'voiceRelayChatReply', kind: 'text' },
  'voice-relay-unprompted': { field: 'voiceRelayUnprompted', kind: 'text' },
  'voice-relay-failure': { field: 'voiceRelayFailure', kind: 'text' },
  'voice-guest-prompt': { field: 'voiceGuestPrompt', kind: 'text' },
};
