// What each setting in the account's snapshot does on this host: the value it
// takes, what has to happen when it changes, and what is said about it. One
// entry per setting (or per group that changes together); the order is the
// order they are applied in.

import { TtsBackendId, TTS_VOICE_SETTING, relayFrom, type SharedSettings } from '@patch/wire';
import type { Logger } from 'pino';
import { setAccountTimeZone } from './accountTime.js';
import type { Daemon } from './chatRunner.js';
import type { HostStateStore } from './hostState.js';
import type { HostSettings, HostSettingsFields } from './hostSettings.js';
import { toolsPromptOverride } from './toolsPrompt.js';

interface Entry {
  /** The values this entry takes from the snapshot; a key left out is not changed. */
  read?: (shared: SharedSettings) => Partial<HostSettingsFields>;
  /** For a setting the host does not mirror: has it changed? */
  changed?: (shared: SharedSettings) => boolean;
  /** Applied on every snapshot, not only when `read` differs. */
  always?: boolean;
  apply?: (shared: SharedSettings) => void;
  log?: (settings: HostSettings) => string | [object, string];
}

export interface SharedSettingsDeps {
  settings: HostSettings;
  logger: Logger;
  store: HostStateStore;
  /** The daemon is built after the settings are wired, so it is read when the first snapshot arrives. */
  daemon: () => Pick<
    Daemon,
    | 'browser'
    | 'permissionMode'
    | 'specialThread'
    | 'goals'
    | 'watches'
    | 'parks'
    | 'permissions'
    | 'setAutoJobs'
  >;
  webBotAuth: Parameters<Daemon['browser']['manager']['setWebBotAuth']>[0];
  useWhisperModel: (model: string) => void;
  applyEndpoints: (shared: SharedSettings) => void;
  setAcpAgents: (agents: SharedSettings['acpAgents']) => void;
  setDefaultModel: (model: string) => void;
  applySpecialThreadModel: () => void;
  applyManagerSettings: () => void;
  applyHarnessConfig: () => void;
  applySpeechEngine: () => void;
  logVoiceGaps: () => void;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const defined = <T extends object>(patch: T): Partial<T> =>
  Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) as Partial<T>;

function table(d: SharedSettingsDeps): Entry[] {
  const { settings: s, logger } = d;
  const daemon = d.daemon();
  return [
    { read: (n) => ({ experimentalFeatures: n.experimentalFeatures }) },
    { always: true, apply: (n) => setAccountTimeZone(n.timezone) },
    {
      read: (n) => ({ webBotAuthEnabled: n.agentIdentity.enabled }),
      apply: () =>
        daemon.browser.manager.setWebBotAuth(s.webBotAuthEnabled ? d.webBotAuth : undefined),
      log: () => [{ enabled: s.webBotAuthEnabled }, 'Web Bot Auth browser signing changed'],
    },
    {
      changed: (n) => n.permissionModeDefault !== daemon.permissionMode.default(),
      apply: (n) => {
        daemon.permissionMode.setDefault(n.permissionModeDefault);
        d.store.update({ permissionModeDefault: n.permissionModeDefault });
        logger.info(
          { permissionModeDefault: n.permissionModeDefault },
          'default permission mode changed',
        );
      },
    },
    {
      always: true,
      apply: (n) => daemon.permissionMode.setProviderDefaults(n.providerPermissionDefaults),
    },
    { always: true, apply: d.applyEndpoints },
    { always: true, apply: (n) => d.setAcpAgents(n.acpAgents) },
    { always: true, apply: (n) => d.setDefaultModel(n.defaultModel) },
    { read: (n) => ({ agentDefaultModel: n.agentDefaultModel }) },
    {
      read: (n) => ({ specialThreadModel: n.specialThreadModel }),
      apply: d.applySpecialThreadModel,
    },
    { read: (n) => ({ agentsCanCall: n.agentsCanCall }) },
    {
      read: (n) => ({ voiceConfig: n.voiceConfig }),
      log: () => [{ voiceConfig: s.voiceConfig }, 'voice config changed'],
      apply: d.logVoiceGaps,
    },
    {
      read: (n) => ({ callMode: n.callMode }),
      log: () => [{ callMode: s.callMode }, 'call mode changed'],
      apply: d.logVoiceGaps,
    },
    {
      read: (n) => defined({ ttsBackend: n.ttsBackend }),
      log: () => [{ ttsBackend: s.ttsBackend }, 'speech engine changed'],
    },
    ...TtsBackendId.options.map(
      (engine): Entry => ({
        read: (n) => defined({ [TTS_VOICE_SETTING[engine]]: n[TTS_VOICE_SETTING[engine]] }),
        log: () => [{ engine, voice: s[TTS_VOICE_SETTING[engine]] }, 'speech voice changed'],
      }),
    ),
    {
      read: (n) => defined({ elevenLabsModel: n.elevenLabsModel }),
      log: () => [{ elevenLabsModel: s.elevenLabsModel }, 'elevenlabs model changed'],
    },
    {
      read: (n) => defined({ elevenLabsSpeechModel: n.elevenLabsSpeechModel }),
      log: () => [
        { elevenLabsSpeechModel: s.elevenLabsSpeechModel },
        'elevenlabs speech model changed',
      ],
    },
    {
      read: (n) => ({ voiceAgent: n.voiceAgent }),
      log: () => [{ voiceAgent: s.voiceAgent }, 'voice agent setup changed'],
      apply: d.logVoiceGaps,
    },
    { read: (n) => ({ voiceTones: n.voiceTones }) },
    {
      read: (n) => ({ deviceDictation: n.deviceDictation }),
      log: () => [{ deviceDictation: s.deviceDictation }, 'per-device dictation engines changed'],
    },
    {
      read: (n) => ({ managerVoicePrompt: n.managerVoicePrompt }),
      log: () => 'manager voice prompt changed',
    },
    {
      read: (n) => ({ voiceInstructions: n.voiceInstructions }),
      log: () => 'voice instructions changed',
    },
    {
      read: (n) => ({ voiceDirectCallReply: n.voiceDirectCallReply }),
      log: () => 'direct call reply note changed',
    },
    {
      read: (n) => ({
        videoSharpness: n.videoSharpness,
        voiceStartMessages: n.voiceStartMessages,
        callCostLimits: {
          warnUsd: n.callCostWarnUsd,
          ...(n.callCostAutoStop ? { autoStopUsd: n.callCostAutoStopUsd } : {}),
        },
        voiceRelay: relayFrom(n),
      }),
    },
    {
      read: (n) => ({ voiceProfiles: n.voiceProfiles }),
      log: () => [
        {
          profiles: s.voiceProfiles.map((p) => ({
            name: p.name,
            access: p.access,
            samples: p.samples,
          })),
        },
        'voice profiles changed',
      ],
    },
    {
      read: (n) => ({ voiceGuestPrompt: n.voiceGuestPrompt }),
      log: () => 'voice guest prompt changed',
    },
    {
      read: (n) => ({ voiceMatchThreshold: n.voiceMatchThreshold }),
      log: () => [{ voiceMatchThreshold: s.voiceMatchThreshold }, 'voice match threshold changed'],
    },
    {
      read: (n) => ({ managerPrompt: n.managerPrompt, managerFolder: n.managerFolder }),
      apply: d.applyManagerSettings,
      log: () => [{ managerFolder: s.managerFolder }, 'manager prompt or folder changed'],
    },
    {
      read: (n) => ({ managerContextWindow: n.managerContextWindow }),
      apply: () => daemon.specialThread.setContextWindow(s.managerContextWindow),
      log: () => [
        { managerContextWindow: s.managerContextWindow },
        'manager context window changed',
      ],
    },
    {
      read: (n) => ({
        goalGuidance: n.goalGuidance,
        goalModel: n.goalModel,
        goalRefusalLimit: n.goalRefusalLimit,
        goalStringency: n.goalStringency,
      }),
      apply: () => daemon.goals.setRefusalLimit(s.goalRefusalLimit),
      log: () => [
        {
          goalModel: s.goalModel,
          goalRefusalLimit: s.goalRefusalLimit,
          goalStringency: s.goalStringency,
        },
        'goal settings changed',
      ],
    },
    {
      read: (n) => ({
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
        meetingResearchSeconds: n.meetingResearchSeconds,
      }),
    },
    {
      read: (n) => ({ meetingTranscriptionModel: n.meetingTranscriptionModel }),
      apply: () => d.useWhisperModel(s.meetingTranscriptionModel),
      log: () => [
        { meetingTranscriptionModel: s.meetingTranscriptionModel },
        'meeting transcription model changed',
      ],
    },
    {
      read: (n) => ({
        watchCheckInPrompt: n.watchCheckInPrompt,
        watchCheckInMinutes: n.watchCheckInMinutes,
      }),
      apply: () =>
        daemon.watches.configureCheckIn({
          intervalMs: s.watchCheckInMinutes * 60_000,
          prompt: s.watchCheckInPrompt,
        }),
      log: () => [
        { watchCheckInMinutes: s.watchCheckInMinutes },
        'watch check-in settings changed',
      ],
    },
    { read: (n) => ({ chatNameInterval: n.chatNameInterval }) },
    { read: (n) => ({ autoJobs: n.autoJobs }), apply: () => daemon.setAutoJobs(s.autoJobs) },
    { read: (n) => ({ autoResumeRateLimit: n.autoResumeRateLimit }) },
    {
      read: (n) => ({ limitBehaviour: n.limitBehaviour }),
      apply: () => daemon.parks.setLimitBehaviour(s.limitBehaviour),
      log: () => [{ limitBehaviour: s.limitBehaviour }, 'limit behaviour changed'],
    },
    { read: (n) => ({ autoUpdateHosts: n.autoUpdateHosts }) },
    {
      read: (n) => ({
        questionExpiry: n.questionExpiry,
        questionExpirySeconds: n.questionExpirySeconds,
        questionExpiredPrompt: n.questionExpiredPrompt,
      }),
      apply: () =>
        daemon.permissions.setQuestionExpiry({
          enabled: s.questionExpiry,
          seconds: s.questionExpirySeconds,
          expiredPrompt: s.questionExpiredPrompt,
        }),
    },
    {
      read: (n) => ({
        harnessSystemPrompt: n.harnessSystemPrompt || undefined,
        harnessToolsPrompt: toolsPromptOverride(n.harnessToolsPrompt),
        harnessSkills: n.harnessSkills ?? undefined,
        harnessMemoryEnabled: n.harnessMemoryEnabled,
      }),
      apply: d.applyHarnessConfig,
      log: () => 'agent behaviour layers changed',
    },
    {
      read: (n) => ({ toolPromptOverrides: n.toolPromptOverrides }),
      log: () => 'tool prompt overrides changed',
    },
    {
      read: (n) => ({ smallJobModels: n.smallJobModels }),
      log: () => [{ smallJobModels: s.smallJobModels }, 'small-job models changed'],
    },
    { always: true, apply: d.applySpeechEngine },
    {
      read: (n) => ({ accountStrategy: n.accountStrategy, backgroundAccount: n.backgroundAccount }),
    },
  ];
}

/** The applier: `(shared) => void`, running each entry whose value moved, or that is `always`. */
export function createSharedSettingsApplier(
  d: SharedSettingsDeps,
): (shared: SharedSettings) => void {
  let entries: Entry[] | undefined;
  return (shared) => {
    entries ??= table(d);
    for (const e of entries) {
      const patch = e.read?.(shared) ?? {};
      const moved = e.changed
        ? e.changed(shared)
        : Object.entries(patch).some(
            ([k, v]) => !same(d.settings[k as keyof HostSettingsFields], v),
          );
      if (!moved && !e.always) continue;
      d.settings.set(patch);
      const said = e.log?.(d.settings);
      if (typeof said === 'string') d.logger.info(said);
      else if (said) d.logger.info(said[0], said[1]);
      e.apply?.(shared);
    }
  };
}
