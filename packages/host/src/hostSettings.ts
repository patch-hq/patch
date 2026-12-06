// The host's shared settings, in one place. Seeded from host.json; the account's
// settings snapshot replaces them (sharedSettingsTable.ts), and the few settings
// a host owns itself (its name, whether it runs the Manager, its MCP servers and
// tool groups) change through
// `set` too. Nothing else assigns to these fields, so a value that survives a
// restart is persisted by the same call that changes it.

import {
  DEFAULT_SHARED_SETTINGS,
  limitBehaviourFromAutoResume,
  relayFrom,
  TTS_VOICE_SETTING,
  type SharedSettings,
  type VoiceRelayInstructions,
} from '@patch/wire';
import type { Logger } from 'pino';
import type { CostLimits } from './audio/call-cost-guard.js';
import type { HostStateFile, HostStateStore } from './hostState.js';
import type { MeetingPrompts } from './meeting.js';
import { seedMcpServers } from './mcpServers.js';

/** Persisted, and given a value when host.json has none. */
const DEFAULTED = [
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
  'harnessMcpServers',
  'patchMcpEnabled',
  'keepAwakeOnAc',
  'voiceToolGroupsOff',
  'agentToolGroupsOff',
] as const satisfies readonly (keyof HostStateFile)[];
type Defaulted = (typeof DEFAULTED)[number];

/** Persisted, and absent until the account says. */
const OPTIONAL = [
  'managerPrompt',
  'managerFolder',
  'defaultModel',
  'elevenLabsModel',
  'elevenLabsSpeechModel',
  ...Object.values(TTS_VOICE_SETTING),
  'harnessSystemPrompt',
  'harnessToolsPrompt',
  'harnessSkills',
] as const satisfies readonly (keyof HostStateFile)[];
type Optional = (typeof OPTIONAL)[number];

type Persisted = Required<Pick<HostStateFile, Defaulted>> & Pick<HostStateFile, Optional>;

/** From the last snapshot, never persisted: the next connect sends them again. */
const LIVE = [
  'experimentalFeatures',
  'agentsCanCall',
  'voiceConfig',
  'callMode',
  'voiceAgent',
  'voiceTones',
  'deviceDictation',
  'managerVoicePrompt',
  'voiceInstructions',
  'voiceDirectCallReply',
  'videoSharpness',
  'voiceStartMessages',
  'voiceProfiles',
  'voiceGuestPrompt',
  'voiceMatchThreshold',
  'meetingResearchSeconds',
  'meetingTranscriptionModel',
  'accountStrategy',
  'backgroundAccount',
] as const satisfies readonly (keyof SharedSettings)[];

type Live = Pick<SharedSettings, (typeof LIVE)[number]> & {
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
const PERSISTED_KEYS = new Set<string>([...DEFAULTED, ...OPTIONAL]);

/** Defaulted fields the host fills itself rather than from the account's defaults. */
const OWN_DEFAULTS = [
  'hostName',
  'runsManager',
  'ttsBackend',
  'harnessMcpServers',
  'patchMcpEnabled',
  'keepAwakeOnAc',
  'voiceToolGroupsOff',
  'agentToolGroupsOff',
] as const satisfies readonly Defaulted[];

const FROM_DEFAULTS = [
  ...LIVE,
  ...DEFAULTED.filter(
    (k): k is Exclude<Defaulted, (typeof OWN_DEFAULTS)[number]> =>
      !(OWN_DEFAULTS as readonly string[]).includes(k),
  ),
] as const;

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

export function createHostSettings(
  store: HostStateStore,
  hostName: string,
  logger: Logger,
): HostSettings {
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
    // A host that predates the MCP list is seeded once from the retired Browser tools toggle.
    harnessMcpServers: seedMcpServers(p.harnessBrowserToolsEnabled ?? false),
    patchMcpEnabled: true,
    keepAwakeOnAc: true,
    voiceToolGroupsOff: [],
    agentToolGroupsOff: [],
    ...Object.fromEntries(Object.entries(p).filter(([k]) => PERSISTED_KEYS.has(k))),
    set(patch) {
      Object.assign(settings, patch);
      const kept = Object.entries(patch).filter(([k]) => PERSISTED_KEYS.has(k));
      if (kept.length > 0) store.update(Object.fromEntries(kept));
    },
  };
  if (p.harnessMcpServers === undefined) {
    store.update({ harnessMcpServers: settings.harnessMcpServers });
    logger.info(
      {
        harnessMcpServers: settings.harnessMcpServers.map((s) => ({
          name: s.name,
          enabled: s.enabled,
        })),
      },
      'MCP server list seeded from the Browser tools toggle',
    );
  }
  // A host state written before the setting reads as what autoResumeRateLimit meant.
  if (p.limitBehaviour === undefined)
    settings.limitBehaviour = limitBehaviourFromAutoResume(settings.autoResumeRateLimit);
  return settings;
}
