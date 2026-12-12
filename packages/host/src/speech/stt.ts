// Speech to text: the current engine, the transcribers built on it, and the per-call resolver. Engine changes go through `swap`.

import type { Logger } from 'pino';
import { SpeechToTextEngine, type VoiceHostFacts } from '@patch/wire/audio';
import { requireKnown } from '@patch/wire';
import type { HostConfig, HostSpeechBackend } from '../config.js';
import type { HostLifecycle } from '../hostLifecycle.js';
import type { HostSettings } from '../hostSettings.js';
import type { HostStateStore } from '../hostState.js';
import { createDictationTranscribers, type DictationTranscribers } from '../audio/hosted-stt.js';
import { ParakeetWhisperBackend } from '../audio/parakeet.js';
import { ParakeetLiveRecognizer } from '../audio/parakeet-live.js';
import { createSpeechToTextResolver } from '../audio/stt-engines.js';
import type { WhisperBackend } from '../audio/whisper.js';
import { sttEngineFor, type SttHost } from './sttEngines.js';

export interface SttDeps extends SttHost {
  hostState: Pick<HostStateStore, 'get' | 'update'>;
  settings: Pick<
    HostSettings,
    'voiceConfig' | 'meetingTranscriptionModel' | 'sttNoSpeechThreshold' | 'sttLogprobThreshold'
  >;
  lifecycle: Pick<HostLifecycle, 'own'>;
  config: Pick<HostConfig, 'patchHome' | 'audio'>;
  logger: Logger;
}

export interface Stt {
  /** The engine in use now. */
  current(): WhisperBackend;
  /** Always forwards to the engine in use now, so a swap reaches open sessions. */
  readonly whisper: WhisperBackend;
  dictation(): DictationTranscribers;
  /** The streaming model for dictation on the `host` engine; absent when this host has none. */
  readonly liveRecognizer: ParakeetLiveRecognizer | undefined;
  /** The backend that reads a turn-based call for the account's engine choice. */
  resolve: (engine: SpeechToTextEngine) => WhisperBackend;
  /** Run the engine the account's setting names, when this host can; otherwise say why, and refuse by name. Rerun on a new key or component. */
  repick(): void;
  /** The engine's own account of what this host can do, over `f`. */
  facts(f: VoiceHostFacts): VoiceHostFacts;
}

export async function createStt(deps: SttDeps): Promise<Stt> {
  const { config, hostState, settings, logger, lifecycle, voice } = deps;
  let engineId: HostSpeechBackend = config.audio.whisperBackend;
  let current!: WhisperBackend;
  let dictation!: DictationTranscribers;

  const install = (next: WhisperBackend): void => {
    current = next;
    if (settings.meetingTranscriptionModel !== '')
      next.useModel?.(settings.meetingTranscriptionModel);
    dictation = createDictationTranscribers({
      logger: logger.child({ component: 'hosted-stt' }),
      local: next,
      deepgramApiKey: () => deps.providerKeys.get('deepgram'),
      elevenlabsApiKey: () => deps.providerKeys.get('elevenlabs'),
    });
  };
  install(sttEngineFor(engineId).build(deps));

  // The new engine is in use at once; the replaced one closes after its own warm-up finishes.
  let swaps: Promise<void> = Promise.resolve();
  const swap = (id: HostSpeechBackend): void => {
    const previous = current;
    const next = sttEngineFor(id).build(deps);
    install(next);
    swaps = swaps.then(async () => {
      try {
        await previous.close().catch(() => undefined);
        if (id === 'parakeet' && current === next) await (next as ParakeetWhisperBackend).warm();
      } catch (err) {
        logger.error({ err: String(err), engine: id }, 'speech engine failed to load');
      }
    });
  };
  lifecycle.own('whisper', 'engines', async () => {
    await swaps;
    await current.close();
  });

  const ownStt = new Map<string, WhisperBackend>();
  lifecycle.own('speech-to-text backends', 'engines', () =>
    Promise.all([...ownStt.values()].map((b) => b.close())),
  );
  const own = (engine: string, make: () => WhisperBackend): WhisperBackend => {
    let b = ownStt.get(engine);
    if (!b) {
      b = make();
      ownStt.set(engine, b);
    }
    return b;
  };
  const resolve = createSpeechToTextResolver({
    build: (engine) => sttEngineFor(engineId).resolve(engine, { host: deps, current, own }),
  });

  // Load the on-host model now so a broken install aborts boot; without the voice component, Parakeet names it on first use.
  const voiceReady = !voice.isArtifact || voice.installed();
  if (engineId === 'parakeet' && voiceReady) await (current as ParakeetWhisperBackend).warm();
  let liveRecognizer: ParakeetLiveRecognizer | undefined;
  if (config.audio.parakeetStreamingModelDir !== undefined) {
    const live = new ParakeetLiveRecognizer({
      logger: logger.child({ component: 'parakeet-live' }),
      modelDir: config.audio.parakeetStreamingModelDir,
      sherpaEntry: () => voice.loc().sherpaEntry,
    });
    liveRecognizer = live;
    lifecycle.own('live recognizer', 'engines', () => live.close());
    if (voiceReady) await live.warm();
  }

  return {
    current: () => current,
    whisper: new Proxy({} as WhisperBackend, {
      get: (_t, key) => {
        const cur = current as unknown as Record<PropertyKey, unknown>;
        const v = cur[key];
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(cur) : v;
      },
    }),
    dictation: () => dictation,
    liveRecognizer,
    resolve,
    facts: (f) => sttEngineFor(engineId).facts(f),
    repick() {
      const choice = settings.voiceConfig.speechToText;
      let picked: HostSpeechBackend;
      try {
        picked = sttEngineFor(engineId).pick(
          requireKnown(SpeechToTextEngine, choice, 'The speech to text engine'),
          deps,
        );
      } catch (err) {
        logger.error(
          { err: String(err), speechToText: choice },
          'speech engine cannot run on this host',
        );
        picked = 'off';
      }
      if (picked === hostState.get().speechBackend) return;
      hostState.update({ speechBackend: picked });
      engineId = picked;
      logger.info({ speechToText: choice, speech: picked }, 'speech engine changed');
      swap(picked);
    },
  };
}
