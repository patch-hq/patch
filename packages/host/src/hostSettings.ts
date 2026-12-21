// The host's shared settings in one place: seeded from host.json, replaced by the account's snapshot, and `set` for the few the host owns (persisted by the same call).

import {
  DEFAULT_SHARED_SETTINGS,
  limitBehaviourFromAutoResume,
  relayFrom,
  TTS_VOICE_SETTING,
  type SharedSettings,
  type TtsBackendId,
  type VoiceRelayInstructions,
} from '@patch/wire';
import type { CostLimits } from './audio/call-cost-guard.js';
import type { HostStateFile, HostStateStore } from './hostState.js';
import type { MeetingPrompts } from './meeting.js';

/**
 * How the host keeps each snapshot setting it mirrors. `own`: persisted, and the
 * host fills its own default. `defaulted`: persisted, and the account's default
 * until host.json says. `optional`: persisted, and absent until the account says.
 * `live`: from the last snapshot, never persisted; the next connect sends it again.
 */
const KEPT = {
  hostName: 'own',
  runsManager: 'own',
  ttsBackend: 'own',
  keepAwakeOnAc: 'own',
  chatNameInterval: 'defaulted',
  autoJobs: 'defaulted',
  managerContextWindow: 'defaulted',
  goalStringency: 'defaulted',
  goalGuidance: 'defaulted',
  goalModel: 'defaulted',
  watchCheckInPrompt: 'defaulted',
  watchCheckInMinutes: 'defaulted',
  autoResumeRateLimit: 'defaulted',
  limitBehaviour: 'defaulted',
  autoUpdateHosts: 'defaulted',
  questionExpiry: 'defaulted',
  questionExpirySeconds: 'defaulted',
  questionExpiredPrompt: 'defaulted',
  toolPromptOverrides: 'defaulted',
  promptOverrides: 'defaulted',
  smallJobModels: 'defaulted',
  harnessMemoryEnabled: 'defaulted',
  harnessMcpServers: 'defaulted',
  patchMcpEnabled: 'defaulted',
  voiceToolGroupsOff: 'defaulted',
  agentToolGroupsOff: 'defaulted',
  managerPrompt: 'optional',
  managerFolder: 'optional',
  defaultModel: 'optional',
  elevenLabsModel: 'optional',
  elevenLabsSpeechModel: 'optional',
  harnessSystemPrompt: 'optional',
  harnessToolsPrompt: 'optional',
  harnessSkills: 'optional',
  ...(Object.fromEntries(Object.values(TTS_VOICE_SETTING).map((k) => [k, 'optional'])) as {
    [K in (typeof TTS_VOICE_SETTING)[TtsBackendId]]: 'optional';
  }),
  experimentalPhoneControl: 'live',
  experimentalComputerUse: 'live',
  experimentalScreens: 'live',
  agentsCanCall: 'live',
  voiceConfig: 'live',
  callMode: 'live',
  voiceAgent: 'live',
  voiceTones: 'live',
  deviceDictation: 'live',
  managerVoicePrompt: 'live',
  voiceInstructions: 'live',
  voiceDirectCallReply: 'live',
  videoSharpness: 'live',
  voiceStartMessages: 'live',
  voiceProfiles: 'live',
  voiceGuestPrompt: 'live',
  voiceMatchThreshold: 'live',
  sttNoSpeechThreshold: 'live',
  sttLogprobThreshold: 'live',
  meetingResearchSeconds: 'live',
  meetingTranscriptionModel: 'live',
  accountStrategy: 'live',
  backgroundAccount: 'live',
  folderAccounts: 'live',
} as const;

type KeptAs<K extends 'own' | 'defaulted' | 'optional' | 'live'> = {
  [Key in keyof typeof KEPT]: (typeof KEPT)[Key] extends K ? Key : never;
}[keyof typeof KEPT];
type Defaulted = KeptAs<'own' | 'defaulted'>;
type Persisted = Required<Pick<HostStateFile, Defaulted>> & Pick<HostStateFile, KeptAs<'optional'>>;

const keysKept = (...kinds: string[]): string[] =>
  Object.entries(KEPT)
    .filter(([, kind]) => kinds.includes(kind))
    .map(([key]) => key);

type Live = Pick<SharedSettings, KeptAs<'live'>> & {
  agentDefaultModel?: string;
  specialThreadModel?: string;
  webBotAuthEnabled: boolean;
  callCostLimits: CostLimits;
  voiceRelay: VoiceRelayInstructions;
  meetingPrompts: MeetingPrompts;
  meetingModels: { analysis: string; cleanup: string; research: string };
};

export type HostSettingsFields = Persisted & Live;
export type HostSettings = HostSettingsFields & {
  /** Assign, and write to host.json whichever of these it keeps. */
  set(patch: Partial<HostSettingsFields>): void;
};

/** Every persisted field; `set` writes the ones a patch names. */
const PERSISTED_KEYS = new Set(keysKept('own', 'defaulted', 'optional'));

/** What a host that has not heard from the account yet runs on: the account's own defaults. */
const FROM_DEFAULTS = keysKept('defaulted', 'live') as KeptAs<'defaulted' | 'live'>[];

const pick = <T, K extends keyof T>(o: T, keys: readonly K[]): Pick<T, K> =>
  Object.fromEntries(keys.map((k) => [k, o[k]])) as Pick<T, K>;

/** What the host keeps in a shape other than the snapshot's. */
export const derivedFrom = (n: SharedSettings) => ({
  callCostLimits: {
    warnUsd: n.callCostWarnUsd,
    ...(n.callCostAutoStop ? { autoStopUsd: n.callCostAutoStopUsd } : {}),
  },
  voiceRelay: relayFrom(n),
  meetingPrompts: {
    now: n.meetingNowPrompt,
    notes: n.meetingNotesPrompt,
    actions: n.meetingActionsPrompt,
  },
  meetingModels: {
    analysis: n.meetingAnalysisModel,
    cleanup: n.meetingCleanupModel,
    research: n.meetingResearchModel,
  },
});

export function createHostSettings(store: HostStateStore, hostName: string): HostSettings {
  const p = store.get();
  // A host that has not heard from the account yet runs on the account's own defaults.
  const settings: HostSettings = {
    ...pick(DEFAULT_SHARED_SETTINGS, FROM_DEFAULTS),
    ...derivedFrom(DEFAULT_SHARED_SETTINGS),
    hostName,
    runsManager: false,
    ttsBackend: 'kokoro',
    managerContextWindow: 200,
    webBotAuthEnabled: false,
    keepAwakeOnAc: true,
    ...Object.fromEntries(Object.entries(p).filter(([k]) => PERSISTED_KEYS.has(k))),
    set(patch) {
      Object.assign(settings, patch);
      const kept = Object.entries(patch).filter(([k]) => PERSISTED_KEYS.has(k));
      if (kept.length > 0) store.update(Object.fromEntries(kept));
    },
  };
  // A host state written before the setting reads as what autoResumeRateLimit meant.
  if (p.limitBehaviour === undefined)
    settings.limitBehaviour = limitBehaviourFromAutoResume(settings.autoResumeRateLimit);
  return settings;
}
