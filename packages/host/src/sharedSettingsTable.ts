// What each snapshot setting does on this host: its value, what happens on change, what is said. Order is application order.

import { TtsBackendId, TTS_VOICE_SETTING, type SharedSettings } from '@patch/wire';
import type { Logger } from 'pino';
import { setAccountTimeZone } from './accountTime.js';
import type { AcpRegistry } from './acpRegistry.js';
import type { Daemon } from './chatRunner.js';
import type { HostStateStore } from './hostState.js';
import { derivedFrom, type HostSettings, type HostSettingsFields } from './hostSettings.js';
import { toolsPromptOverride } from './toolsPrompt.js';

type Key = keyof HostSettingsFields & keyof SharedSettings;

interface Entry {
  /** Settings taken as they are, by name; applied when any of them differs from this host's. */
  take?: Key[];
  /** `take`, but a value the snapshot leaves out keeps the host's. */
  takeIfSent?: Key[];
  /** For values that are not a plain copy. */
  read?: (shared: SharedSettings) => Partial<HostSettingsFields>;
  /** For a setting the host does not mirror: has it changed? */
  changed?: (shared: SharedSettings) => boolean;
  /** Applied on every snapshot, not only when the value moved. */
  always?: boolean;
  apply?: (shared: SharedSettings) => void;
  /** What is said once it has changed: a message and the settings it carries. */
  log?: [message: string, ...fields: (keyof HostSettingsFields)[]] | (() => [object, string]);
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
    | 'settings'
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
  acpRegistry: Pick<AcpRegistry, 'setConfigured'>;
  setDefaultModel: (model: string) => void;
  applySpecialThreadModel: () => void;
  applyManagerSettings: () => void;
  applyHarnessConfig: () => void;
  refreshMcpTools: () => void;
  applySpeechEngine: () => void;
  logVoiceGaps: () => void;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function table(d: SharedSettingsDeps): Entry[] {
  const { settings: s, logger } = d;
  const daemon = d.daemon();
  const baseLogLevel = logger.level;
  return [
    { take: ['experimentalPhoneControl', 'experimentalScreens', 'experimentalComputerUse'] },
    { always: true, apply: (n) => setAccountTimeZone(n.timezone) },
    {
      always: true,
      apply: (n) => {
        logger.level = n.developerLogging === true ? 'debug' : baseLogLevel;
      },
    },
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
    { always: true, apply: d.applyEndpoints },
    { always: true, apply: (n) => d.acpRegistry.setConfigured(n.acpAgents) },
    { always: true, apply: (n) => d.setDefaultModel(n.defaultModel) },
    { take: ['agentDefaultModel'] },
    { take: ['specialThreadModel'], apply: d.applySpecialThreadModel },
    { take: ['agentsCanCall'] },
    { take: ['voiceConfig'], log: ['voice config changed', 'voiceConfig'], apply: d.logVoiceGaps },
    { take: ['callMode'], log: ['call mode changed', 'callMode'], apply: d.logVoiceGaps },
    { takeIfSent: ['ttsBackend'], log: ['speech engine changed', 'ttsBackend'] },
    ...TtsBackendId.options.map(
      (engine): Entry => ({
        takeIfSent: [TTS_VOICE_SETTING[engine]],
        log: () => [{ engine, voice: s[TTS_VOICE_SETTING[engine]] }, 'speech voice changed'],
      }),
    ),
    { takeIfSent: ['elevenLabsModel'], log: ['elevenlabs model changed', 'elevenLabsModel'] },
    {
      takeIfSent: ['elevenLabsSpeechModel'],
      log: ['elevenlabs speech model changed', 'elevenLabsSpeechModel'],
    },
    {
      take: ['voiceAgent'],
      log: ['voice agent setup changed', 'voiceAgent'],
      apply: d.logVoiceGaps,
    },
    { take: ['voiceTones'] },
    {
      take: ['deviceDictation'],
      log: ['per-device dictation engines changed', 'deviceDictation'],
    },
    { take: ['managerVoicePrompt'], log: ['manager voice prompt changed'] },
    { take: ['voiceInstructions'], log: ['voice instructions changed'] },
    { take: ['voiceDirectCallReply'], log: ['direct call reply note changed'] },
    {
      take: ['videoSharpness', 'voiceStartMessages'],
      read: derivedFrom,
    },
    {
      take: ['voiceProfiles'],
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
    { take: ['voiceGuestPrompt'], log: ['voice guest prompt changed'] },
    {
      take: ['sttNoSpeechThreshold'],
      log: ['speech no-speech threshold changed', 'sttNoSpeechThreshold'],
    },
    {
      take: ['sttLogprobThreshold'],
      log: ['speech word-confidence threshold changed', 'sttLogprobThreshold'],
    },
    {
      take: ['voiceMatchThreshold'],
      log: ['voice match threshold changed', 'voiceMatchThreshold'],
    },
    {
      take: ['managerPrompt', 'managerFolder'],
      apply: d.applyManagerSettings,
      log: ['manager prompt or folder changed', 'managerFolder'],
    },
    {
      take: ['managerContextWindow'],
      apply: () => daemon.specialThread.setContextWindow(s.managerContextWindow),
      log: ['manager context window changed', 'managerContextWindow'],
    },
    {
      take: ['goalGuidance', 'goalModel', 'goalStringency'],
      log: ['goal settings changed', 'goalModel', 'goalStringency'],
    },
    {
      take: ['meetingResearchSeconds'],
    },
    {
      take: ['meetingTranscriptionModel'],
      apply: () => d.useWhisperModel(s.meetingTranscriptionModel),
      log: ['meeting transcription model changed', 'meetingTranscriptionModel'],
    },
    {
      take: ['watchCheckInPrompt', 'watchCheckInMinutes'],
      apply: () =>
        daemon.watches.configureCheckIn({
          intervalMs: s.watchCheckInMinutes * 60_000,
        }),
      log: ['watch check-in settings changed', 'watchCheckInMinutes'],
    },
    { take: ['chatNameInterval'] },
    { take: ['autoJobs'], apply: () => daemon.setAutoJobs(s.autoJobs) },
    { take: ['autoResumeRateLimit'] },
    { take: ['limitBehaviour'] },
    { take: ['autoUpdateHosts'] },
    {
      take: ['questionExpiry', 'questionExpirySeconds', 'questionExpiredPrompt'],
      apply: () =>
        daemon.permissions.setQuestionExpiry({
          enabled: s.questionExpiry,
          seconds: s.questionExpirySeconds,
        }),
    },
    {
      take: ['harnessMemoryEnabled'],
      read: (n) => ({
        harnessSystemPrompt: n.harnessSystemPrompt || undefined,
        harnessToolsPrompt: toolsPromptOverride(n.harnessToolsPrompt),
        harnessSkills: n.harnessSkills ?? undefined,
      }),
      apply: d.applyHarnessConfig,
      log: ['agent behaviour layers changed'],
    },
    {
      take: ['harnessMcpServers', 'patchMcpEnabled', 'voiceToolGroupsOff', 'agentToolGroupsOff'],
      apply: () => {
        d.applyHarnessConfig();
        d.refreshMcpTools();
      },
      log: () => [
        {
          harnessMcpServers: s.harnessMcpServers.map((m) => ({ name: m.name, enabled: m.enabled })),
          patchMcpEnabled: s.patchMcpEnabled,
          voiceToolGroupsOff: s.voiceToolGroupsOff,
          agentToolGroupsOff: s.agentToolGroupsOff,
        },
        'tools changed',
      ],
    },
    { take: ['toolPromptOverrides'], log: ['tool prompt overrides changed'] },
    { take: ['promptOverrides'], log: ['prompt overrides changed'] },
    { take: ['smallJobModels'], log: ['small-job models changed', 'smallJobModels'] },
    { always: true, apply: d.applySpeechEngine },
    { take: ['accountStrategy', 'backgroundAccount'] },
    { take: ['folderAccounts'], apply: () => d.daemon().settings.applyFolderAccounts() },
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
      const patch: Record<string, unknown> = { ...e.read?.(shared) };
      for (const k of e.take ?? []) patch[k] = shared[k];
      for (const k of e.takeIfSent ?? []) if (shared[k] !== undefined) patch[k] = shared[k];
      const moved = e.changed
        ? e.changed(shared)
        : Object.entries(patch).some(([k, v]) => !same(d.settings[k as Key], v));
      if (!moved && !e.always) continue;
      d.settings.set(patch);
      if (typeof e.log === 'function') d.logger.info(...e.log());
      else if (e.log) {
        const [message, ...fields] = e.log;
        if (fields.length === 0) d.logger.info(message);
        else d.logger.info(Object.fromEntries(fields.map((f) => [f, d.settings[f]])), message);
      }
      e.apply?.(shared);
    }
  };
}
