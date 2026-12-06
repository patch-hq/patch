// The host's shared settings, in one place. Seeded from host.json; the account's
// settings snapshot replaces them (sharedSettingsTable.ts), and the few settings
// a host owns itself (its name, whether it runs the Manager) change through
// `set` too. Nothing else assigns to these fields, so a value that survives a
// restart is persisted by the same call that changes it.

import {
  DEFAULT_AUTO_JOBS,
  DEFAULT_GOAL_MODEL,
  DEFAULT_GOAL_REFUSAL_LIMIT,
  DEFAULT_GOAL_STRINGENCY,
  DEFAULT_MEETING_ACTIONS_PROMPT,
  DEFAULT_MEETING_MODEL,
  DEFAULT_MEETING_NOTES_PROMPT,
  DEFAULT_MEETING_NOW_PROMPT,
  DEFAULT_QUESTION_EXPIRED_PROMPT,
  DEFAULT_SHARED_SETTINGS,
  DEFAULT_SMALL_JOB_MODELS,
  DEFAULT_WATCH_CHECK_IN_MINUTES,
  DEFAULT_WATCH_CHECK_IN_PROMPT,
  QUESTION_EXPIRY_SECONDS_DEFAULT,
  limitBehaviourFromAutoResume,
  relayFrom,
  type SharedSettings,
  type VoiceRelayInstructions,
} from '@patch/wire';
import { DEFAULT_CALL_MODE, DEFAULT_VOICE_AGENT, DEFAULT_VOICE_CONFIG } from '@patch/wire/audio';
import type { CostLimits } from './audio/call-cost-guard.js';
import type { HostStateFile, HostStateStore } from './hostState.js';
import type { MeetingPrompts } from './meeting.js';

/** Persisted, and given a value when host.json has none. */
type Defaulted =
  | 'hostName'
  | 'runsManager'
  | 'ttsBackend'
  | 'chatNameInterval'
  | 'autoJobs'
  | 'managerContextWindow'
  | 'goalStringency'
  | 'goalGuidance'
  | 'goalModel'
  | 'goalRefusalLimit'
  | 'watchCheckInPrompt'
  | 'watchCheckInMinutes'
  | 'autoResumeRateLimit'
  | 'limitBehaviour'
  | 'autoUpdateHosts'
  | 'questionExpiry'
  | 'questionExpirySeconds'
  | 'questionExpiredPrompt'
  | 'toolPromptOverrides'
  | 'smallJobModels'
  | 'harnessMemoryEnabled';

/** Persisted, and absent until the account says. */
const OPTIONAL = [
  'managerPrompt',
  'managerFolder',
  'elevenLabsModel',
  'elevenLabsSpeechModel',
  'kokoroVoice',
  'elevenLabsVoice',
  'openaiVoice',
  'geminiVoice',
  'deepgramVoice',
  'harnessSystemPrompt',
  'harnessToolsPrompt',
  'harnessSkills',
] as const satisfies readonly (keyof HostStateFile)[];
type Optional = (typeof OPTIONAL)[number];

type Persisted = Required<Pick<HostStateFile, Defaulted>> & Pick<HostStateFile, Optional>;

/** From the last snapshot, never persisted: the next connect sends them again. */
type Live = Pick<
  SharedSettings,
  | 'experimentalFeatures'
  | 'agentsCanCall'
  | 'voiceConfig'
  | 'callMode'
  | 'voiceAgent'
  | 'voiceTones'
  | 'deviceDictation'
  | 'managerVoicePrompt'
  | 'voiceInstructions'
  | 'voiceDirectCallReply'
  | 'videoSharpness'
  | 'voiceStartMessages'
  | 'voiceProfiles'
  | 'voiceGuestPrompt'
  | 'voiceMatchThreshold'
  | 'meetingResearchSeconds'
  | 'meetingTranscriptionModel'
  | 'accountStrategy'
  | 'backgroundAccount'
> & {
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
const PERSISTED_KEYS = new Set<string>([
  ...OPTIONAL,
  'hostName',
  'runsManager',
  'ttsBackend',
  'chatNameInterval',
  'autoJobs',
  'managerContextWindow',
  'goalStringency',
  'goalGuidance',
  'goalModel',
  'goalRefusalLimit',
  'watchCheckInPrompt',
  'watchCheckInMinutes',
  'autoResumeRateLimit',
  'limitBehaviour',
  'autoUpdateHosts',
  'questionExpiry',
  'questionExpirySeconds',
  'questionExpiredPrompt',
  'toolPromptOverrides',
  'smallJobModels',
  'harnessMemoryEnabled',
] satisfies (Defaulted | Optional)[]);

export function createHostSettings(store: HostStateStore, hostName: string): HostSettings {
  const p = store.get();
  const d = DEFAULT_SHARED_SETTINGS;
  const autoResumeRateLimit = p.autoResumeRateLimit ?? true;
  const settings: HostSettings = {
    ...Object.fromEntries(OPTIONAL.map((k) => [k, p[k]])),
    hostName: p.hostName ?? hostName,
    runsManager: p.runsManager ?? false,
    ttsBackend: p.ttsBackend ?? 'kokoro',
    chatNameInterval: p.chatNameInterval ?? 0,
    autoJobs: p.autoJobs ?? { ...DEFAULT_AUTO_JOBS },
    managerContextWindow: p.managerContextWindow ?? 200,
    goalStringency: p.goalStringency ?? DEFAULT_GOAL_STRINGENCY,
    goalGuidance: p.goalGuidance ?? '',
    goalModel: p.goalModel ?? DEFAULT_GOAL_MODEL,
    goalRefusalLimit: p.goalRefusalLimit ?? DEFAULT_GOAL_REFUSAL_LIMIT,
    watchCheckInPrompt: p.watchCheckInPrompt ?? DEFAULT_WATCH_CHECK_IN_PROMPT,
    watchCheckInMinutes: p.watchCheckInMinutes ?? DEFAULT_WATCH_CHECK_IN_MINUTES,
    autoResumeRateLimit,
    // A host state written before the setting reads as what autoResumeRateLimit meant.
    limitBehaviour: p.limitBehaviour ?? limitBehaviourFromAutoResume(autoResumeRateLimit),
    autoUpdateHosts: p.autoUpdateHosts ?? true,
    questionExpiry: p.questionExpiry ?? true,
    questionExpirySeconds: p.questionExpirySeconds ?? QUESTION_EXPIRY_SECONDS_DEFAULT,
    questionExpiredPrompt: p.questionExpiredPrompt ?? DEFAULT_QUESTION_EXPIRED_PROMPT,
    toolPromptOverrides: p.toolPromptOverrides ?? {},
    smallJobModels: p.smallJobModels ?? [...DEFAULT_SMALL_JOB_MODELS],
    harnessMemoryEnabled: p.harnessMemoryEnabled ?? false,

    experimentalFeatures: d.experimentalFeatures,
    agentsCanCall: d.agentsCanCall,
    voiceConfig: DEFAULT_VOICE_CONFIG,
    callMode: DEFAULT_CALL_MODE,
    voiceAgent: DEFAULT_VOICE_AGENT,
    voiceTones: d.voiceTones,
    deviceDictation: d.deviceDictation,
    managerVoicePrompt: d.managerVoicePrompt,
    voiceInstructions: d.voiceInstructions,
    voiceDirectCallReply: d.voiceDirectCallReply,
    videoSharpness: d.videoSharpness,
    voiceStartMessages: d.voiceStartMessages,
    voiceProfiles: d.voiceProfiles,
    voiceGuestPrompt: d.voiceGuestPrompt,
    voiceMatchThreshold: d.voiceMatchThreshold,
    meetingResearchSeconds: d.meetingResearchSeconds,
    meetingTranscriptionModel: d.meetingTranscriptionModel,
    accountStrategy: d.accountStrategy,
    backgroundAccount: d.backgroundAccount,
    webBotAuthEnabled: false,
    callCostLimits: { warnUsd: d.callCostWarnUsd },
    voiceRelay: relayFrom(d),
    meetingPrompts: {
      now: DEFAULT_MEETING_NOW_PROMPT,
      notes: DEFAULT_MEETING_NOTES_PROMPT,
      actions: DEFAULT_MEETING_ACTIONS_PROMPT,
    },
    meetingModels: {
      analysis: DEFAULT_MEETING_MODEL,
      cleanup: DEFAULT_MEETING_MODEL,
      research: DEFAULT_MEETING_MODEL,
    },
    set(patch) {
      Object.assign(settings, patch);
      const kept = Object.entries(patch).filter(([k]) => PERSISTED_KEYS.has(k));
      if (kept.length > 0) store.update(Object.fromEntries(kept));
    },
  };
  return settings;
}
