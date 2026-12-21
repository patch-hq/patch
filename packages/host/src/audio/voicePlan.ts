import {
  dictationEngineFor,
  gapsFor,
  needsFor,
  refusalMessage,
  setupVoice,
  toneFor,
  voiceBackendFor,
  type AudioSessionStartEvent,
  type VoiceSurface,
  type DictationEngine,
  type VoiceAgentSetting,
  type VoiceBackend,
  type VoiceConfig,
  type VoiceFeature,
} from '@patch/wire/audio';
import type { VoiceTokenClaims } from '@patch/auth';
import { limitAudioError } from './providerLimits.js';
import type { Refusal } from './closeCodes.js';
import type { AudioServerOptions } from './serverOptions.js';

export type PlanDeps = Pick<
  AudioServerOptions,
  | 'getVoiceConfig'
  | 'getVoiceAgent'
  | 'getVoiceTones'
  | 'getCallMode'
  | 'getTtsBackend'
  | 'getDeviceDictation'
  | 'voiceFacts'
  | 'providerLimits'
  | 'onCallRefused'
>;

/** What a session is to be, read from the account's settings when it starts. */
export interface VoicePlan {
  surface: VoiceSurface;
  voiceConfig: VoiceConfig;
  agent: VoiceAgentSetting;
  tone: string | undefined;
  /** Dictation has no conversation cell: it runs on the engine chosen for the kind of surface. */
  dictationEngine: DictationEngine | null;
  backend: VoiceBackend;
}

/**
 * Which backend the session runs on (spec/07 § Two kinds of call), refused when
 * this host cannot run it: by the first thing readiness finds missing, or by a
 * provider already known to be out of credits, which the refusal says at once.
 */
export function planVoice(
  deps: PlanDeps,
  claims: VoiceTokenClaims,
  start: AudioSessionStartEvent,
  surface: VoiceSurface,
): VoicePlan | Refusal {
  const voiceConfig = deps.getVoiceConfig();
  const agent = claims.agent ?? deps.getVoiceAgent();
  const tone = toneFor(deps.getVoiceTones(), agent.provider, setupVoice(agent));
  const setup = {
    config: voiceConfig,
    agent,
    callMode: deps.getCallMode(),
    ttsBackend: deps.getTtsBackend(),
  } as const;
  let dictationEngine: DictationEngine | null = null;
  let feature: VoiceFeature;
  if (surface === 'announcement') {
    feature = { feature: 'spoken-alert' };
  } else if (surface === 'dictation') {
    try {
      dictationEngine = dictationEngineFor(voiceConfig.dictation, start.surfaceKind, {
        surfaceId: start.surfaceId,
        deviceDictation: deps.getDeviceDictation?.(),
      });
    } catch (e) {
      return { code: 'whisper_unavailable', message: (e as Error).message };
    }
    feature = { feature: 'dictation', engine: dictationEngine };
  } else {
    feature = { feature: 'call', surface };
  }
  const backend: VoiceBackend =
    feature.feature === 'call' ? voiceBackendFor(setup.callMode, agent, feature.surface) : 'local';
  const gap = gapsFor(feature, setup, deps.voiceFacts()).find(
    (g): g is typeof g & { code: Refusal['code'] } => g.code !== 'device_not_ready',
  );
  if (gap !== undefined) return { code: gap.code, message: refusalMessage(gap) };
  const limited = needsFor(feature, setup)
    .flatMap((need) =>
      need.kind === 'key' &&
      (need.provider === 'gemini' || need.provider === 'openai' || need.provider === 'elevenlabs')
        ? [deps.providerLimits?.get(need.provider)]
        : [],
    )
    .find((held) => held !== undefined);
  if (limited !== undefined) {
    const { message } = limitAudioError(limited);
    deps.onCallRefused?.({ chatId: start.chatId, message });
    return { code: 'voice_provider_limit', message };
  }
  return { surface, voiceConfig, agent, tone, dictationEngine, backend };
}
