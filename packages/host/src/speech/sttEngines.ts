// The speech-to-text engines a host can run, keyed by `speechBackend` in host.json.

import { localSocketPath } from '../localSocket.js';
import { join, resolve } from 'node:path';
import type { Logger } from 'pino';
import type { SpeechToTextEngine, VoiceHostFacts } from '@patch/wire/audio';
import { providerKeyInfo } from '@patch/wire';
import type { ComponentManager } from '../components.js';
import type { HostConfig, HostSpeechBackend } from '../config.js';
import { programDir } from '../installPaths.js';
import type { ProviderKeyStore } from '../providerKeys.js';
import type { HostSettings } from '../hostSettings.js';
import { sidecarSpawn } from '../sidecar.js';
import { ElevenLabsScribeBackend } from '../audio/elevenlabs-stt.js';
import { DeepgramTranscribeBackend } from '../audio/hosted-stt.js';
import { ParakeetWhisperBackend } from '../audio/parakeet.js';
import {
  createWhisper,
  GroqWhisperBackend,
  LocalWhisperBackend,
  validateWhisperCredentials,
  type WhisperBackend,
} from '../audio/whisper.js';
import { mockSttEngine } from './testEngines.js';
import type { VoiceFiles } from './voiceFiles.js';

export interface SttHost {
  config: Pick<HostConfig, 'patchHome' | 'audio'>;
  components: Pick<ComponentManager, 'describe' | 'runtimeDir'>;
  providerKeys: Pick<ProviderKeyStore, 'get' | 'has'>;
  voice: VoiceFiles;
  logger: Logger;
  /** Read per request: the account's speech-to-text confidence cut-offs. */
  settings: Pick<HostSettings, 'sttNoSpeechThreshold' | 'sttLogprobThreshold'>;
}

export interface SttEngine {
  build(host: SttHost): WhisperBackend;
  /** The engine to run for the account's choice; throws when this host cannot run it. */
  pick(choice: SpeechToTextEngine, host: SttHost): HostSpeechBackend;
  /** The backend that reads `engine` for a turn-based call; throws when this host cannot run it. */
  resolve(
    engine: SpeechToTextEngine,
    ctx: {
      host: SttHost;
      current: WhisperBackend;
      /** One backend of this resolver's own per engine, made on first use. */
      own: (engine: string, make: () => WhisperBackend) => WhisperBackend;
    },
  ): WhisperBackend;
  /** What this host tells surfaces about its voice engines and keys. */
  facts(f: VoiceHostFacts): VoiceHostFacts;
}

const FOR_CHOICE: Record<SpeechToTextEngine, HostSpeechBackend> = {
  groq: 'groq',
  whisper: 'local',
  parakeet: 'parakeet',
  elevenlabs: 'elevenlabs',
  deepgram: 'deepgram',
};

/** A machine with the Whisper component (weights verified, runtime built) runs `local` with it. */
const whisperComponentInstalled = (host: SttHost): boolean =>
  host.components.describe().find((c) => c.id === 'whisper')?.state === 'installed';

const whisperOfComponent = (host: SttHost): WhisperBackend => {
  const spawn = sidecarSpawn('whisper', host.config.patchHome, host.components);
  return createWhisper({
    backend: 'local',
    logger: host.logger,
    localModelPath: join(host.config.patchHome, 'components', 'whisper'),
    localSidecarSocket: localSocketPath(host.config.patchHome, 'whisper'),
    localSidecarCwd: spawn.cwd,
    localSidecarEnv: spawn.env,
    uvPath: spawn.uvPath,
  });
};

const scribe = (host: SttHost): ElevenLabsScribeBackend =>
  new ElevenLabsScribeBackend({
    logger: host.logger,
    apiKey: () => host.providerKeys.get('elevenlabs'),
  });

const deepgram = (host: SttHost): DeepgramTranscribeBackend =>
  new DeepgramTranscribeBackend({
    logger: host.logger,
    apiKey: () => host.providerKeys.get('deepgram'),
  });

function buildProduct(id: Exclude<HostSpeechBackend, 'mock'>, host: SttHost): WhisperBackend {
  const { audio } = host.config;
  if (id === 'elevenlabs') return scribe(host);
  if (id === 'deepgram') return deepgram(host);
  if (id === 'local' && whisperComponentInstalled(host)) {
    host.logger.info(
      { component: 'whisper' },
      'STT enabled: the Whisper component is installed on this machine',
    );
    return whisperOfComponent(host);
  }
  return createWhisper({
    backend: id,
    logger: host.logger,
    groqApiKey: () => host.providerKeys.get('groq'),
    noSpeechThreshold: () => host.settings.sttNoSpeechThreshold,
    logprobThreshold: () => host.settings.sttLogprobThreshold,
    ...(audio.parakeetModelDir !== undefined ? { parakeetModelDir: audio.parakeetModelDir } : {}),
    sherpaEntry: () => host.voice.loc().sherpaEntry,
    ...(audio.whisperLocalSidecarUrl !== undefined
      ? { localSidecarUrl: audio.whisperLocalSidecarUrl }
      : {}),
    ...(audio.whisperModelPath !== undefined ? { localModelPath: audio.whisperModelPath } : {}),
    ...(id === 'local' && audio.whisperLocalSidecarUrl === undefined
      ? {
          localSidecarSocket: localSocketPath(host.config.patchHome, 'whisper'),
          localSidecarCwd:
            process.env['WHISPER_SIDECAR_CWD'] ??
            resolve(programDir, '..', '..', 'whisper-sidecar'),
        }
      : {}),
  });
}

/** An engine this host cannot run is refused by name, never swapped for another. */
function pickProduct(choice: SpeechToTextEngine, host: SttHost): HostSpeechBackend {
  const named = FOR_CHOICE[choice];
  if (named === 'local' && whisperComponentInstalled(host)) return named;
  validateWhisperCredentials({ ...host.config.audio, whisperBackend: named });
  // A hosted engine runs on the account's key, which arrives with the snapshot.
  const keyId =
    named === 'groq' || named === 'elevenlabs' || named === 'deepgram' ? named : undefined;
  if (keyId !== undefined && !host.providerKeys.has(keyId)) {
    throw new Error(
      `The account has no ${providerKeyInfo(keyId).label} key. Add it in Settings → Connected services.`,
    );
  }
  return named;
}

function resolveProduct(
  engine: SpeechToTextEngine,
  { host, current, own }: Parameters<SttEngine['resolve']>[1],
): WhisperBackend {
  if (engine === 'groq') {
    return current instanceof GroqWhisperBackend
      ? current
      : own('groq', () =>
          createWhisper({
            backend: 'groq',
            logger: host.logger,
            groqApiKey: () => host.providerKeys.get('groq'),
            noSpeechThreshold: () => host.settings.sttNoSpeechThreshold,
            logprobThreshold: () => host.settings.sttLogprobThreshold,
          }),
        );
  }
  if (engine === 'elevenlabs') {
    return current instanceof ElevenLabsScribeBackend
      ? current
      : own('elevenlabs', () => scribe(host));
  }
  if (engine === 'deepgram') {
    return current instanceof DeepgramTranscribeBackend
      ? current
      : own('deepgram', () => deepgram(host));
  }
  if (engine === 'parakeet') {
    const dir = host.config.audio.parakeetModelDir;
    if (dir === undefined) throw new Error('Parakeet is not installed on this host');
    return current instanceof ParakeetWhisperBackend
      ? current
      : own('parakeet', () =>
          createWhisper({ backend: 'parakeet', logger: host.logger, parakeetModelDir: dir }),
        );
  }
  if (current instanceof LocalWhisperBackend) return current;
  return own('whisper', () => whisperOfComponent(host));
}

const productEngine = (id: Exclude<HostSpeechBackend, 'mock'>): SttEngine => ({
  build: (host) => buildProduct(id, host),
  pick: pickProduct,
  resolve: resolveProduct,
  facts: (f) => f,
});

const ENGINES: Record<HostSpeechBackend, SttEngine> = {
  off: productEngine('off'),
  groq: productEngine('groq'),
  elevenlabs: productEngine('elevenlabs'),
  deepgram: productEngine('deepgram'),
  local: productEngine('local'),
  parakeet: productEngine('parakeet'),
  mock: mockSttEngine,
};

export const sttEngineFor = (id: HostSpeechBackend): SttEngine => ENGINES[id];
