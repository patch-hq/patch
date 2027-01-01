// This host's `host.host` self-description, rebuilt from live state each time so a surface
// never renders a stale backend or component list, and published after anything it reports changes.

import { hashedMachineId, readMachineId } from '@patch/wire/machine-id';
import {
  type HostInfoEvent,
  type SandboxState,
  type ScreenMode,
  TTS_VOICE_SETTING,
  TtsBackendId,
} from '@patch/wire';
import type { AcpRegistry } from './acpRegistry.js';
import type { ClaudeAccounts } from './accounts/claudeAccounts.js';
import type { Daemon } from './chatRunner.js';
import type { ClaudeProvision } from './claudeProvision.js';
import { CODEX_BACKEND_ID, type CodexAccounts } from './codexAccounts.js';
import type { ComponentManager } from './components.js';
import type { ProviderLimits } from './audio/providerLimits.js';
import type { VoiceCatalogStore } from './audio/voiceCatalog.js';
import type { PlanCredits } from './audio/elevenlabs-usage.js';
import type { createVoiceLedger } from './audio/voiceLedger.js';
import type { Harness } from './harness.js';
import { claudeBackendEntry, describeHost as buildHostDescription } from './host.js';
import type { HostSettings } from './hostSettings.js';
import type { FolderTrust } from './folderTrust.js';
import { patchToolDescriptions } from './mcp.js';
import { SPECIAL_THREAD_IDS, specialThreadFolder } from './specialThreads.js';
import type { HostEnv } from './hostEnv.js';
import type { UpdateService } from './update/service.js';
import type { createServerLink } from './serverLink.js';
import type { Speech } from './speech/index.js';
import { getPatchToolsPrompt } from './toolsPrompt.js';
import { BUILT_AT, GIT_SHA, VERSION } from './version.js';

/** The live parts a description reads; looked up at each call, so they may be built after this. */
export interface HostDescriptionParts {
  hostId: string;
  patchHome: string;
  link: Pick<ReturnType<typeof createServerLink>, 'send'>;
  daemon: Pick<Daemon, 'permissionMode' | 'settings' | 'strays'>;
  claudeAccounts: Pick<ClaudeAccounts, 'awsProfiles' | 'credentialOk'>;
  codexAccounts: Pick<CodexAccounts, 'runtime' | 'report'>;
  claude: Pick<ClaudeProvision, 'state'>;
  acpRegistry: Pick<AcpRegistry, 'backendEntries'>;
  components: Pick<ComponentManager, 'describe'>;
  selfUpdate: Pick<UpdateService, 'report'>;
  hostEnv: Pick<HostEnv, 'state'>;
  /** Whether the agent sandbox works; undefined until the first check has answered. */
  sandbox: () => SandboxState | undefined;
  harness: { mcpTools: Harness['mcpTools']; claudeMcp: Pick<Harness['claudeMcp'], 'entries'> };
  speech: () => Speech | undefined;
  voiceLocal: () => ReturnType<typeof buildHostDescription>['voiceLocal'];
  voiceCatalog: Pick<VoiceCatalogStore, 'snapshot'>;
  voiceLedger: Pick<ReturnType<typeof createVoiceLedger>, 'totals'>;
  elevenLabsPlan: () => PlanCredits | undefined;
  providerLimits: Pick<ProviderLimits, 'list'>;
  screenMode: () => ScreenMode;
  folderTrust: Pick<FolderTrust, 'list'>;
}

export function createHostDescription(settings: HostSettings, parts: () => HostDescriptionParts) {
  const machineId = hashedMachineId(readMachineId());
  const describe = (): HostInfoEvent => {
    const p = parts();
    const plan = p.elevenLabsPlan();
    const firstChunkMs = p.speech()?.tts.firstChunkMs();
    return buildHostDescription({
      awsProfiles: p.claudeAccounts.awsProfiles(),
      chatFolders: Object.fromEntries(
        SPECIAL_THREAD_IDS.map((id) => [id, specialThreadFolder(p.patchHome, id)]),
      ),
      hostId: p.hostId,
      hostName: settings.hostName,
      hostVersion: VERSION,
      gitSha: GIT_SHA,
      builtAt: BUILT_AT,
      ...p.selfUpdate.report(),
      trustedFolders: p.folderTrust.list(),
      userEnv: p.hostEnv.state(),
      sandbox: p.sandbox(),
      permissionModeDefault: p.daemon.permissionMode.default(),
      ...(settings.defaultModel !== undefined ? { defaultModel: settings.defaultModel } : {}),
      machineId,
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
      ...(settings.deepinfraModel !== undefined ? { deepinfraModel: settings.deepinfraModel } : {}),
      ttsVoices: { ...p.speech()?.tts.voices() },
      voiceLocal: p.voiceLocal(),
      voiceCatalog: p.voiceCatalog.snapshot(),
      voiceUsage: {
        ...p.voiceLedger.totals(Date.now()),
        ...(plan !== undefined ? { elevenLabsPlan: { used: plan.used, limit: plan.limit } } : {}),
      },
      voiceLimits: p.providerLimits.list(),
      autoJobs: settings.autoJobs,
      questionExpiry: settings.questionExpiry,
      questionExpirySeconds: settings.questionExpirySeconds,
      harnessToolsPromptDefault: getPatchToolsPrompt(),
      toolPromptDefaults: patchToolDescriptions(),
      ...(settings.harnessSkills !== undefined ? { harnessSkills: settings.harnessSkills } : {}),
      harnessMemoryEnabled: settings.harnessMemoryEnabled,
      claudeMcp: p.harness.claudeMcp.entries(),
      keepAwakeOnAc: settings.keepAwakeOnAc,
      screenMode: p.screenMode(),
      mcpTools: p.harness.mcpTools(),
    });
  };
  return { describe, publish: (): void => parts().link.send(describe()) };
}
