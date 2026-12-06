// What the host knows and does about voice: which engines and keys it has, each provider's
// credits and catalog, the hosted speech engines, the optional components the engines wait
// on, and the speech stack that runs on top of them.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { providerLimitMessage, type WireEvent } from '@patch/wire';
import { hostGaps, refusalMessage, type VoiceHostFacts } from '@patch/wire/audio';
import type { Logger } from 'pino';
import { createCartesiaTts } from '../audio/cartesia-tts.js';
import { createDeepgramTts } from '../audio/deepgram-tts.js';
import { createDeepInfraTts, DEEPINFRA_MODELS } from '../audio/deepinfra-tts.js';
import { createElevenLabs } from '../audio/elevenlabs.js';
import { fetchPlanCredits, type PlanCredits } from '../audio/elevenlabs-usage.js';
import { createGeminiTts } from '../audio/gemini-tts.js';
import { createGoogleTts } from '../audio/google-tts.js';
import { createOpenAiTts } from '../audio/openai-tts.js';
import { ProviderLimits } from '../audio/providerLimits.js';
import { createSmartTurnDetector, type TurnDetector } from '../audio/smartTurn.js';
import { provisionSidecarRuntime, resolveUv } from '../audio/sidecarRuntime.js';
import { RecentVoices, SpeakerId, speakerModelPath } from '../audio/speakerId.js';
import { VoiceCatalogStore } from '../audio/voiceCatalog.js';
import type { SpeechUsage } from '../audio/voiceCost.js';
import { createVoiceLedger } from '../audio/voiceLedger.js';
import { TurnModelUnavailableError } from '../link/voiceRequests.js';
import { ComponentManager, componentRuntimeDir } from '../components.js';
import type { HostConfig } from '../config.js';
import type { HostLifecycle } from '../hostLifecycle.js';
import type { HostSettings } from '../hostSettings.js';
import type { HostStateStore } from '../hostState.js';
import { bundledBuildInfo, bundledSidecarDir } from '../installPaths.js';
import type { ProviderKeyStore } from '../providerKeys.js';
import { runProcess, uvCandidates } from '../sidecar.js';
import { BUILD_TARGET } from '../version.js';
import { voiceComponentDir, voiceComponentInstalled, voiceLocations } from '../voiceComponent.js';
import { startSpeech, type Speech } from './index.js';
import { sttEngineFor } from './sttEngines.js';

export interface VoiceHostDeps {
  config: HostConfig;
  logger: Logger;
  lifecycle: HostLifecycle;
  settings: HostSettings;
  hostState: Pick<HostStateStore, 'get' | 'update'>;
  providerKeys: ProviderKeyStore;
  hostId: string;
  /** The host's description changed. */
  publish: () => void;
  /** To every surface. */
  emit: (event: WireEvent) => void;
  /** To the server over the link. */
  send: (event: WireEvent) => void;
  catalogFetch?: ConstructorParameters<typeof VoiceCatalogStore>[0]['fetchImpl'];
}

export function createVoiceHost(d: VoiceHostDeps) {
  const { config, logger, settings, providerKeys, publish } = d;
  const componentsRoot = join(config.patchHome, 'components');
  let plan: PlanCredits | undefined;
  let speech: Speech | undefined;
  let turnDetector: Promise<TurnDetector> | null = null;

  const catalog = new VoiceCatalogStore({
    ...(d.catalogFetch ? { fetchImpl: d.catalogFetch } : {}),
    key: (provider) => providerKeys.get(provider),
    anthropicWorkspace: () => providerKeys.anthropicWorkspace(),
    onChange: publish,
    onError: (provider, message) =>
      logger.error({ provider, err: message }, 'voice: could not read the provider catalog'),
  });
  const ledger = createVoiceLedger(join(config.patchHome, 'voice-usage.jsonl'));

  // Where voice's native pieces are: the voice component on an installed host, the workspace
  // dependencies from a source checkout.
  const voiceDir = voiceComponentDir(config.patchHome);
  const isArtifact = bundledBuildInfo() !== undefined;
  const loc = (): ReturnType<typeof voiceLocations> => voiceLocations(voiceDir, isArtifact);
  const speakerId = new SpeakerId({
    logger: logger.child({ component: 'speaker-id' }),
    modelPath: () => speakerModelPath(componentsRoot),
    sherpaEntry: () => loc().sherpaEntry,
  });
  d.lifecycle.own('speaker id', 'work', () => speakerId.close());

  const components = new ComponentManager({
    root: componentsRoot,
    hostId: d.hostId,
    serverUrl: config.serverUrl,
    ...(BUILD_TARGET !== undefined ? { target: BUILD_TARGET } : {}),
    emit: d.send,
    logger: logger.child({ component: 'components' }),
    onSettled: () => {
      publish();
      speech?.settle();
    },
    // A voice component's weights are useless without the Python sidecar that reads them, and
    // the artifact carries that sidecar's source and none of its wheels: installing the
    // component is where the runtime gets built.
    provisionRuntime: async (spec, onProgress) => {
      const runtime = spec.runtime;
      /* v8 ignore next -- only called for a spec that declares a runtime. */
      if (runtime === undefined) return;
      await provisionSidecarRuntime({
        sourceDir: bundledSidecarDir(runtime.sidecar),
        venvDir: componentRuntimeDir(componentsRoot, spec.id),
        run: runProcess,
        resolveUv: () =>
          resolveUv({
            candidates: uvCandidates(config.patchHome),
            installDir: join(config.patchHome, 'tools'),
            run: runProcess,
            onProgress,
          }),
        onProgress,
        ...(runtime.extraWheels ? { extraWheels: runtime.extraWheels } : {}),
      });
    },
  });

  /** The on-device engines this host has installed: what a surface needs to tell whether it can run a voice feature. */
  const local = (): VoiceHostFacts['localEngines'] => {
    const state = (id: string): string | undefined =>
      components.describe().find((c) => c.id === id)?.state;
    const parakeetDir = config.audio.parakeetModelDir;
    return {
      whisper:
        state('whisper') === 'installed' &&
        existsSync(join(componentsRoot, 'whisper', 'model.bin')),
      parakeet: parakeetDir !== undefined && existsSync(parakeetDir),
      // Installing Kokoro turns it on unless KOKORO_BACKEND says otherwise.
      kokoro:
        process.env['KOKORO_BACKEND'] === undefined
          ? state('kokoro') === 'installed'
          : config.audio.kokoroBackend !== 'off',
    };
  };
  /** What the speech engine this host runs can do, and which keys it needs. */
  const facts = (): VoiceHostFacts =>
    sttEngineFor(d.hostState.get().speechBackend ?? 'off').facts({
      hostName: settings.hostName,
      voiceKeys: providerKeys.held(),
      localEngines: local(),
    });
  /** Said once the account's settings and keys are known, and again when a key changes: sessions on a surface without its key are refused. */
  const logGaps = (): void => {
    const setup = {
      config: settings.voiceConfig,
      agent: settings.voiceAgent,
      callMode: settings.callMode,
      ttsBackend: settings.ttsBackend,
    };
    for (const { feature, gap } of hostGaps(setup, facts())) {
      logger.error(
        { feature: feature.feature, need: gap.need },
        `voice: ${refusalMessage(gap)} Its sessions will be refused.`,
      );
    }
  };

  const limits: ProviderLimits = new ProviderLimits({
    onChange: publish,
    onLimited: (limit, chatId) => {
      // A limit found by a call is told on that call's chat; one read from the plan, on the Manager.
      d.emit({
        type: 'notify',
        chatId: chatId ?? 'thread_manager',
        message: providerLimitMessage(limit),
        priority: 'urgent',
        needsYou: true,
      });
      // ElevenLabs states when credits renew; the others do not.
      const apiKey = limit.provider === 'elevenlabs' ? providerKeys.get('elevenlabs') : undefined;
      if (apiKey && limit.resetsAt === undefined) {
        void fetchPlanCredits({ apiKey })
          .then(notePlan)
          .catch((err: Error) =>
            logger.warn(
              { err: err.message },
              'voice: could not read when ElevenLabs credits renew',
            ),
          );
      }
    },
  });
  /** ElevenLabs' plan as just read: kept for Settings, and what it says about credits is recorded. */
  function notePlan(p: PlanCredits): void {
    plan = p;
    if (p.left <= 0 && !p.usageBilled) {
      limits.record({
        provider: 'elevenlabs',
        ...(p.resetsAt !== undefined ? { resetsAt: p.resetsAt } : {}),
      });
      if (p.resetsAt !== undefined) limits.setReset('elevenlabs', p.resetsAt);
    } else {
      limits.clear('elevenlabs');
    }
  }
  const refreshPlan = (): void => {
    if (!providerKeys.has('elevenlabs')) {
      plan = undefined;
      publish();
      return;
    }
    const apiKey = providerKeys.get('elevenlabs');
    if (apiKey) {
      void fetchPlanCredits({ apiKey })
        .then(notePlan)
        .catch((err: Error) =>
          logger.error(
            { component: 'elevenlabs', err: err.message },
            'elevenlabs: could not read the plan credits',
          ),
        )
        .finally(publish);
    }
  };

  const onUsage = (usage: SpeechUsage): void => {
    ledger.recordSpeech(usage);
    publish();
  };
  const engine = (component: string, key: Parameters<ProviderKeyStore['get']>[0]) => ({
    apiKey: () => providerKeys.get(key),
    logger: logger.child({ component }),
    onUsage,
  });
  const deepinfra = (id: keyof typeof DEEPINFRA_MODELS) =>
    createDeepInfraTts({ model: DEEPINFRA_MODELS[id], ...engine(id, 'deepinfra') });
  const google = (id: 'google-neural2' | 'google-chirp3') =>
    createGoogleTts({ id, ...engine(id, 'googlecloud') });

  void catalog.refreshAll();
  providerKeys.onChange(() => {
    logGaps();
    publish();
    void catalog.refreshAll();
    refreshPlan();
    speech?.keysChanged();
  });
  if (providerKeys.has('elevenlabs')) refreshPlan();

  return {
    components,
    catalog,
    ledger,
    limits,
    notePlan,
    plan: (): PlanCredits | undefined => plan,
    local,
    facts,
    logGaps,
    speakerId,
    recentVoices: new RecentVoices(),
    speech: (): Speech | undefined => speech,
    /** The speech stack; a request that arrives before `start` is reported, not dropped. */
    ready(): Speech {
      if (speech === undefined) throw new Error('host audio stack not ready');
      return speech;
    },
    /** Smart Turn loads on the first turn check, not at boot; a failed load is not remembered. */
    loadTurnDetector(): Promise<TurnDetector> {
      let found: ReturnType<typeof voiceLocations>;
      try {
        found = loc();
      } catch (err) {
        return Promise.reject(new TurnModelUnavailableError((err as Error).message));
      }
      const path = config.audio.turnModelPath ?? found.turnModel;
      if (path === undefined) {
        return Promise.reject(
          new TurnModelUnavailableError(
            'this host has no Smart Turn model (smart_turn.onnx); set TURN_MODEL_PATH',
          ),
        );
      }
      turnDetector ??= createSmartTurnDetector(path, found.nativeDir).catch((err: Error) => {
        turnDetector = null;
        throw new TurnModelUnavailableError(err.message);
      });
      return turnDetector;
    },
    /** Start the speech stack once components and provider keys exist. */
    async start(): Promise<Speech> {
      speech = await startSpeech({
        config,
        components,
        providerKeys,
        hostState: d.hostState,
        settings,
        lifecycle: d.lifecycle,
        logger,
        voice: { isArtifact, installed: () => voiceComponentInstalled(voiceDir), loc },
        publishHost: publish,
        hosted: {
          elevenlabs: createElevenLabs({
            ...engine('elevenlabs', 'elevenlabs'),
            getModel: () => settings.elevenLabsModel,
            getSpeechModel: () => settings.elevenLabsSpeechModel,
          }),
          openai: createOpenAiTts(engine('openai-tts', 'openai')),
          gemini: createGeminiTts(engine('gemini-tts', 'gemini')),
          deepgram: createDeepgramTts(engine('deepgram-tts', 'deepgram')),
          'deepinfra-kokoro': deepinfra('deepinfra-kokoro'),
          'deepinfra-chatterbox': deepinfra('deepinfra-chatterbox'),
          'deepinfra-orpheus': deepinfra('deepinfra-orpheus'),
          'deepinfra-inworld': deepinfra('deepinfra-inworld'),
          cartesia: createCartesiaTts(engine('cartesia-tts', 'cartesia')),
          'google-neural2': google('google-neural2'),
          'google-chirp3': google('google-chirp3'),
        },
      });
      return speech;
    },
  };
}
export type VoiceHost = ReturnType<typeof createVoiceHost>;
