// This host's `host.host` self-description, rebuilt from live state each time so a surface
// never renders a stale backend or component list, and published after anything it reports changes.

import {
  type HostInfoEvent,
  TTS_VOICE_SETTING,
  TtsBackendId,
  type AutoJobUsageRow,
} from '@patch/wire';
import type { AcpRegistry } from './acpRegistry.js';
import type { ClaudeAccounts } from './accounts/claudeAccounts.js';
import type { Daemon } from './chatRunner.js';
import type { ClaudeProvision } from './claudeProvision.js';
import { unsupportedClaudeMcpEntries } from './claudeConfigMcp.js';
import { CODEX_BACKEND_ID, type CodexAccounts } from './codexAccounts.js';
import type { ComponentManager } from './components.js';
import type { ProviderLimits } from './audio/providerLimits.js';
import type { VoiceCatalogStore } from './audio/voiceCatalog.js';
import type { PlanCredits } from './audio/elevenlabs-usage.js';
import type { createVoiceLedger } from './audio/voiceLedger.js';
import type { Harness } from './harness.js';
import { claudeBackendEntry, describeHost as buildHostDescription } from './host.js';
import type { HostSettings } from './hostSettings.js';
import { patchToolDescriptions } from './mcp.js';
import type { SelfUpdateService } from './selfUpdateService.js';
import type { createServerLink } from './serverLink.js';
import type { Speech } from './speech/index.js';
import { getPatchToolsPrompt } from './toolsPrompt.js';
import { browserToolsEnabledOf } from './mcpServers.js';
import { BUILT_AT, GIT_SHA, VERSION } from './version.js';

/** The live parts a description reads; looked up at each call, so they may be built after this. */
export interface HostDescriptionParts {
  hostId: string;
  audioRelayHost: string | undefined;
  link: Pick<ReturnType<typeof createServerLink>, 'lastDrop' | 'send'>;
  daemon: Pick<Daemon, 'permissionMode' | 'settings' | 'strays'>;
  claudeAccounts: Pick<ClaudeAccounts, 'awsProfiles' | 'credentialOk'>;
  oauthError: { message: string } | undefined;
  codexAccounts: Pick<CodexAccounts, 'runtime' | 'report'>;
  claude: Pick<ClaudeProvision, 'state'>;
  acpRegistry: Pick<AcpRegistry, 'backendEntries'>;
  components: Pick<ComponentManager, 'describe'>;
  selfUpdate: Pick<
    SelfUpdateService,
    'updateAvailable' | 'pending' | 'refused' | 'waitingForCalls' | 'stuck' | 'latestVersion'
  >;
  harness: Pick<Harness, 'mcpTools'>;
  speech: () => Speech | undefined;
  voiceLocal: () => ReturnType<typeof buildHostDescription>['voiceLocal'];
  voiceCatalog: Pick<VoiceCatalogStore, 'snapshot'>;
  voiceLedger: Pick<ReturnType<typeof createVoiceLedger>, 'totals'>;
  elevenLabsPlan: () => PlanCredits | undefined;
  providerLimits: Pick<ProviderLimits, 'list'>;
  autoJobRows: () => AutoJobUsageRow[];
}

export function createHostDescription(settings: HostSettings, parts: () => HostDescriptionParts) {
  const describe = (): HostInfoEvent => {
    const p = parts();
    const plan = p.elevenLabsPlan();
    const firstChunkMs = p.speech()?.tts.firstChunkMs();
    return buildHostDescription({
      ...(p.link.lastDrop() ? { lastDisconnect: p.link.lastDrop() } : {}),
      awsProfiles: p.claudeAccounts.awsProfiles(),
      hostId: p.hostId,
      hostName: settings.hostName,
      hostVersion: VERSION,
      gitSha: GIT_SHA,
      builtAt: BUILT_AT,
      updateAvailable: p.selfUpdate.updateAvailable,
      updatePending: p.selfUpdate.pending,
      updateRefused: p.selfUpdate.refused,
      updateWaitingForCalls: p.selfUpdate.waitingForCalls,
      updateStuck: p.selfUpdate.stuck.current(p.selfUpdate.latestVersion),
      permissionModeDefault: p.daemon.permissionMode.default(),
      permissionOverrides: p.daemon.settings.permissionOverrideCount(),
      ...(settings.defaultModel !== undefined ? { defaultModel: settings.defaultModel } : {}),
      runsManager: settings.runsManager,
      scriptPayload: true,
      acpLogin: true,
      managerFinished: true,
      managerClear: true,
      audioRelayHost: p.audioRelayHost,
      backends: [
        {
          id: CODEX_BACKEND_ID,
          label: 'OpenAI Codex',
          version: p.codexAccounts.runtime.version,
          state:
            p.codexAccounts.runtime.provision.state !== 'idle'
              ? p.codexAccounts.runtime.provision.state
              : !p.codexAccounts.runtime.version
                ? 'absent'
                : p.codexAccounts.report().connected
                  ? 'present'
                  : 'logged-out',
          ...(p.codexAccounts.runtime.provision.state === 'failed'
            ? { error: p.codexAccounts.runtime.provision.error }
            : {}),
        },
        claudeBackendEntry({
          executableResolved: p.claude.state.state === 'present',
          provision: p.claude.state,
          version: null,
          credentialOk: p.claudeAccounts.credentialOk,
          ...(p.oauthError ? { error: p.oauthError.message } : {}),
        }),
        ...p.acpRegistry.backendEntries(),
      ],
      components: p.components.describe(),
      ttsBackend: settings.ttsBackend,
      ...(firstChunkMs !== undefined ? { kokoroFirstChunkMs: firstChunkMs } : {}),
      ...Object.fromEntries(
        TtsBackendId.options.flatMap((id) =>
          settings[TTS_VOICE_SETTING[id]] !== undefined
            ? [[TTS_VOICE_SETTING[id], settings[TTS_VOICE_SETTING[id]]]]
            : [],
        ),
      ),
      ...(settings.elevenLabsModel !== undefined
        ? { elevenLabsModel: settings.elevenLabsModel }
        : {}),
      ...(settings.elevenLabsSpeechModel !== undefined
        ? { elevenLabsSpeechModel: settings.elevenLabsSpeechModel }
        : {}),
      ttsVoices: { ...p.speech()?.tts.voices() },
      voiceLocal: p.voiceLocal(),
      voiceCatalog: p.voiceCatalog.snapshot(),
      voiceUsage: {
        ...p.voiceLedger.totals(Date.now()),
        ...(plan !== undefined ? { elevenLabsPlan: { used: plan.used, limit: plan.limit } } : {}),
      },
      voiceLimits: p.providerLimits.list(),
      chatNameInterval: settings.chatNameInterval,
      autoJobs: settings.autoJobs,
      autoJobUsage: p.autoJobRows(),
      autoResumeRateLimit: settings.autoResumeRateLimit || undefined,
      questionExpiry: settings.questionExpiry,
      questionExpirySeconds: settings.questionExpirySeconds,
      ...(settings.harnessSystemPrompt !== undefined
        ? { harnessSystemPrompt: settings.harnessSystemPrompt }
        : {}),
      ...(settings.harnessToolsPrompt !== undefined
        ? { harnessToolsPrompt: settings.harnessToolsPrompt }
        : {}),
      harnessToolsPromptDefault: getPatchToolsPrompt(),
      toolPromptDefaults: patchToolDescriptions(),
      ...(settings.harnessSkills !== undefined ? { harnessSkills: settings.harnessSkills } : {}),
      harnessMemoryEnabled: settings.harnessMemoryEnabled,
      harnessBrowserToolsEnabled: browserToolsEnabledOf(settings.harnessMcpServers),
      harnessMcpServers: settings.harnessMcpServers,
      unsupportedMcpEntries: unsupportedClaudeMcpEntries(),
      patchMcpEnabled: settings.patchMcpEnabled,
      keepAwakeOnAc: settings.keepAwakeOnAc,
      ...(p.daemon.strays.supported ? {} : { strayProcesses: 'unsupported' as const }),
      voiceToolGroupsOff: settings.voiceToolGroupsOff,
      agentToolGroupsOff: settings.agentToolGroupsOff,
      mcpTools: p.harness.mcpTools(),
      harnessClaudeMdEnabled: true,
    });
  };
  return { describe, publish: (): void => parts().link.send(describe()) };
}
