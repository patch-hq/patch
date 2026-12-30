// This host's identity as the rest of the system sees it (spec/02 § Host
// identity, § Agent backends, § Optional components).
//
// A host is one host among several. Everything it says about itself —
// what it is called, what it runs on, which agent backends it has provisioned,
// which large model weights are on its disk — is gathered here and emitted as
// a single `host.host` self-description, so there is exactly one place that
// decides what a host reports and one shape a surface has to render.
//
// NO FALLBACK: a field the host cannot determine is reported as the honest
// absent/failed value, never as a plausible-looking default. A host that
// claims a backend it does not have sends every chat spawned on it into a
// failure that names the wrong cause.

import type { ElevenLabsTtsModel } from './audio/elevenlabs.js';
import { platform, arch } from 'node:os';
import {
  CLAUDE_BACKEND_ID,
  type HostTtsVoices,
  type HostUpdateStatus,
  type SandboxState,
  type ScreenMode,
  type UserEnvState,
  type TtsBackendId,
  type Open,
} from '@patch/wire';
import type {
  AutoJobSettings,
  AwsProfileInfo,
  HostInfoEvent,
  HostBackend,
  HostComponent,
  McpServerTools,
  ClaudeMcpEntry,
} from '@patch/wire';
import type { SdkPermissionMode } from './chatState.js';

export { CLAUDE_BACKEND_ID } from '@patch/wire';
export const CLAUDE_BACKEND_LABEL = 'Claude Code';

export interface HostDescriptionInput {
  hostId: string;
  /** User-editable label; defaults to the host's hostname at registration. */
  hostName: string;
  hostVersion: string;
  /**
   * The source commit and build instant stamped into this host's artifact
   * (spec/11 § Version reporting). Absent when the host runs from a source
   * checkout rather than a built artifact — absent is the honest value, never
   * a guess.
   */
  gitSha?: string | undefined;
  builtAt?: string | undefined;
  updateAvailable: boolean;
  /** A newer build is published but not yet built for this host. */
  updatePending?: boolean | undefined;
  /** Why the last update attempt was refused, in words a surface can show. */
  updateRefused?: string | undefined;
  /** An update is ready and waits for the last open voice call to end. */
  updateWaitingForCalls?: boolean | undefined;
  /** The update has been held or failing long enough to tell the user. */
  /** The update record's projection. */
  update?: HostUpdateStatus | undefined;
  /** The PATH chats run with. */
  userEnv?: UserEnvState | undefined;
  /** Whether the agent sandbox works. */
  sandbox?: SandboxState | undefined;
  permissionModeDefault: SdkPermissionMode;
  /**
   * Absent until this host has read a model catalogue successfully. Absent is
   * meaningful — a spawn naming no model on a host with none is an error saying
   * so, so this must not be filled in with a guess (spec/04 § Spawn).
   */
  defaultModel?: string | undefined;
  /** Salted hash of the OS's machine id (`host.host.machineId`). */
  machineId?: string | undefined;
  backends: HostBackend[];
  components: HostComponent[];
  /**
   * Currently selected Kokoro TTS voice. Absent when Kokoro is not installed
   * or the voice has never been explicitly set.
   */
  kokoroVoice?: string | undefined;
  ttsBackend?: Open<TtsBackendId> | undefined;
  kokoroFirstChunkMs?: number | undefined;
  elevenLabsVoice?: string | undefined;
  openaiVoice?: string | undefined;
  geminiVoice?: string | undefined;
  deepgramVoice?: string | undefined;
  deepinfraKokoroVoice?: string | undefined;
  deepinfraChatterboxVoice?: string | undefined;
  deepinfraOrpheusVoice?: string | undefined;
  deepinfraInworldVoice?: string | undefined;
  cartesiaVoice?: string | undefined;
  googleNeural2Voice?: string | undefined;
  googleChirp3Voice?: string | undefined;
  elevenLabsModel?: ElevenLabsTtsModel | undefined;
  elevenLabsSpeechModel?: ElevenLabsTtsModel | undefined;
  /** What this host read from each speech engine's API: voices, or why not. */
  ttsVoices?: HostTtsVoices | undefined;
  /** The on-device speech engines this host has installed (`host.host.voiceLocal`). */
  voiceLocal: HostInfoEvent['voiceLocal'];
  /** Each voice agent provider's models and voices as this host read them (`host.host.voiceCatalog`). */
  voiceCatalog: HostInfoEvent['voiceCatalog'];
  /** What this host's voice calls have cost (`host.host.voiceUsage`, spec/07 § Call cost). */
  voiceUsage: HostInfoEvent['voiceUsage'];
  /** Voice providers this host has found out of credits (`host.host.voiceLimits`). */
  voiceLimits?: HostInfoEvent['voiceLimits'] | undefined;
  autoJobs: AutoJobSettings;
  /**
   * Whether an unanswered question on this host expires, and the window in
   * seconds (spec/02 § Questions are not approvals).
   */
  questionExpiry: boolean;
  questionExpirySeconds: number;
  /** The built-in patch-tools prompt, so a surface need not ship a copy. */
  harnessToolsPromptDefault?: string | undefined;
  /** Each Patch tool's built-in description, by tool name. */
  toolPromptDefaults?: Record<string, string> | undefined;
  /** Per-host skills to enable on every turn (Task 3). */
  harnessSkills?: string[] | 'all' | undefined;
  /** Whether Claude Code's own persistent memory is enabled on this host. */
  harnessMemoryEnabled: boolean;
  /** The MCP servers in Claude Code's config, with this host's switch for each. */
  claudeMcp: ClaudeMcpEntry[];
  /** Whether the host holds system sleep off on AC power (Settings → Hosts). */
  keepAwakeOnAc: boolean;
  /** The tools each MCP server offered when last read, by server name. */
  mcpTools: Record<string, McpServerTools>;
  /** The AWS profiles this host has, names and regions only (spec/10 § Backend credentials). */
  awsProfiles?: AwsProfileInfo[] | undefined;
  /** Where each fixed-id chat runs on this host by default. */
  chatFolders?: Record<string, string> | undefined;
  /** Screen control's mode (spec/02 § Screen control). */
  screenMode: ScreenMode;
}

/** Assemble this host's `host.host` self-description. */
export function describeHost(input: HostDescriptionInput): HostInfoEvent {
  return {
    type: 'host.host',
    hostId: input.hostId,
    hostName: input.hostName,
    platform: platform(),
    arch: arch(),
    hostVersion: input.hostVersion,
    ...(input.gitSha !== undefined ? { gitSha: input.gitSha } : {}),
    ...(input.builtAt !== undefined ? { builtAt: input.builtAt } : {}),
    callMoves: true,
    screenMode: input.screenMode,
    updateAvailable: input.updateAvailable,
    ...(input.updatePending ? { updatePending: true } : {}),
    ...(input.updateRefused ? { updateRefused: input.updateRefused } : {}),
    ...(input.updateWaitingForCalls ? { updateWaitingForCalls: true } : {}),
    ...(input.update ? { update: input.update } : {}),
    ...(input.userEnv ? { userEnv: input.userEnv } : {}),
    ...(input.sandbox ? { sandbox: input.sandbox } : {}),
    permissionModeDefault: input.permissionModeDefault,
    ...(input.defaultModel !== undefined ? { defaultModel: input.defaultModel } : {}),
    ...(input.machineId !== undefined ? { machineId: input.machineId } : {}),
    backends: input.backends,
    components: input.components,
    ...(input.kokoroVoice !== undefined ? { kokoroVoice: input.kokoroVoice } : {}),
    ...(input.ttsBackend !== undefined ? { ttsBackend: input.ttsBackend } : {}),
    ...(input.kokoroFirstChunkMs !== undefined
      ? { kokoroFirstChunkMs: input.kokoroFirstChunkMs }
      : {}),
    ...(input.elevenLabsVoice !== undefined ? { elevenLabsVoice: input.elevenLabsVoice } : {}),
    ...(input.openaiVoice !== undefined ? { openaiVoice: input.openaiVoice } : {}),
    ...(input.geminiVoice !== undefined ? { geminiVoice: input.geminiVoice } : {}),
    ...(input.deepgramVoice !== undefined ? { deepgramVoice: input.deepgramVoice } : {}),
    ...(input.deepinfraKokoroVoice !== undefined
      ? { deepinfraKokoroVoice: input.deepinfraKokoroVoice }
      : {}),
    ...(input.deepinfraChatterboxVoice !== undefined
      ? { deepinfraChatterboxVoice: input.deepinfraChatterboxVoice }
      : {}),
    ...(input.deepinfraOrpheusVoice !== undefined
      ? { deepinfraOrpheusVoice: input.deepinfraOrpheusVoice }
      : {}),
    ...(input.deepinfraInworldVoice !== undefined
      ? { deepinfraInworldVoice: input.deepinfraInworldVoice }
      : {}),
    ...(input.cartesiaVoice !== undefined ? { cartesiaVoice: input.cartesiaVoice } : {}),
    ...(input.googleNeural2Voice !== undefined
      ? { googleNeural2Voice: input.googleNeural2Voice }
      : {}),
    ...(input.googleChirp3Voice !== undefined
      ? { googleChirp3Voice: input.googleChirp3Voice }
      : {}),
    ...(input.elevenLabsModel !== undefined ? { elevenLabsModel: input.elevenLabsModel } : {}),
    ...(input.elevenLabsSpeechModel !== undefined
      ? { elevenLabsSpeechModel: input.elevenLabsSpeechModel }
      : {}),
    ...(input.ttsVoices !== undefined ? { ttsVoices: input.ttsVoices } : {}),
    voiceLocal: input.voiceLocal,
    voiceCatalog: input.voiceCatalog,
    voiceUsage: input.voiceUsage,
    ...(input.voiceLimits !== undefined ? { voiceLimits: input.voiceLimits } : {}),
    autoJobs: input.autoJobs,
    questionExpiry: input.questionExpiry,
    questionExpirySeconds: input.questionExpirySeconds,
    ...(input.harnessToolsPromptDefault !== undefined
      ? { harnessToolsPromptDefault: input.harnessToolsPromptDefault }
      : {}),
    ...(input.toolPromptDefaults !== undefined
      ? { toolPromptDefaults: input.toolPromptDefaults }
      : {}),
    ...(input.harnessSkills !== undefined ? { harnessSkills: input.harnessSkills } : {}),
    harnessMemoryEnabled: input.harnessMemoryEnabled,
    claudeMcp: input.claudeMcp,
    keepAwakeOnAc: input.keepAwakeOnAc,
    mcpTools: input.mcpTools,
    // Present, even empty, says this host runs Claude on Amazon Bedrock accounts.
    ...(input.awsProfiles !== undefined ? { awsProfiles: input.awsProfiles } : {}),
    ...(input.chatFolders !== undefined ? { chatFolders: input.chatFolders } : {}),
  };
}

/**
 * The Claude Code backend's entry for `host.host.backends[]`.
 *
 * `state` is what the host actually found, in the three cases spec/02
 * § Agent backends enumerates: present (use it), absent (needs provisioning),
 * present-and-logged-out (needs a credential). `version` is null until the
 * executable resolves — null means "not known", never "assume current".
 */
export function claudeBackendEntry(input: {
  executableResolved: boolean;
  /** Where installing a missing Claude Code stands, when the host is doing it. */
  provision?: { state: 'present' | 'installing' | 'absent' | 'failed'; error?: string };
  version: string | null;
  credentialOk: boolean;
}): HostBackend {
  const provisioning = input.provision?.state;
  const state: HostBackend['state'] =
    provisioning === 'installing' || provisioning === 'failed'
      ? provisioning
      : !input.executableResolved
        ? 'absent'
        : input.credentialOk
          ? 'present'
          : 'logged-out';
  const error =
    state === 'installing' || state === 'failed' || state === 'absent'
      ? input.provision?.error
      : undefined;
  return {
    id: CLAUDE_BACKEND_ID,
    label: CLAUDE_BACKEND_LABEL,
    version: input.version,
    state,
    ...(error !== undefined ? { error } : {}),
  };
}
