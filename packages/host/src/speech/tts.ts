// Text to speech: Kokoro and the one router every place that speaks goes through.

import { localSocketPath } from '../localSocket.js';
import type { Logger } from 'pino';
import {
  TTS_BACKEND_PROVIDER,
  TTS_VOICE_SETTING,
  TtsBackendId,
  requireKnownTtsBackend,
  type HostTtsVoices,
} from '@patch/wire';
import { defaultTtsVoice } from '@patch/wire/audio';
import type { ComponentManager } from '../components.js';
import type { HostConfig } from '../config.js';
import type { CredentialBroker } from '../credentialBroker.js';
import type { HostLifecycle } from '../hostLifecycle.js';
import type { HostSettings } from '../hostSettings.js';
import type { ProviderKeyStore } from '../providerKeys.js';
import { sidecarSpawn } from '../sidecar.js';
import { createFollowingKokoro, createKokoro } from '../audio/kokoro.js';
import { createTtsRouter, type TtsBackend } from '../audio/tts.js';

/** How often to re-warm Kokoro while idle, so the first call after a quiet hour skips a full model load. */
const KEEP_WARM_MS = 8 * 60_000;

export interface TtsDeps {
  config: Pick<HostConfig, 'patchHome' | 'audio'>;
  components: Pick<ComponentManager, 'describe' | 'runtimeDir'>;
  providerKeys: Pick<ProviderKeyStore, 'has'>;
  settings: HostSettings;
  untilAnswered: CredentialBroker['untilAnswered'];
  /** Every engine but Kokoro, which this builds. */
  hosted: Omit<Record<TtsBackendId, TtsBackend>, 'kokoro'>;
  publishHost: () => void;
  lifecycle: Pick<HostLifecycle, 'own'>;
  logger: Logger;
}

export interface Tts {
  readonly router: ReturnType<typeof createTtsRouter>;
  readonly backends: Record<TtsBackendId, TtsBackend>;
  /** The voice an engine speaks in for the account: the one chosen, else its provider's first. */
  voice(id: TtsBackendId): string | undefined;
  /** What each engine's API offered, or why the read failed. */
  voices(): HostTtsVoices;
  /** Latest Kokoro time-to-first-audio; a CPU-only box shows up here as tens of seconds. */
  firstChunkMs(): number | undefined;
  /** Read each engine's voices from its provider; an engine with no key here has none to list. */
  refreshVoices(): void;
  /** A component settled: Kokoro follows its component. */
  onComponentsSettled(): void;
}

export function createTts(deps: TtsDeps): Tts {
  const { config, components, providerKeys, settings, publishHost, logger } = deps;
  let firstChunkMs: number | undefined;
  const voices: HostTtsVoices = {};

  // Installing Kokoro turns it on unless KOKORO_BACKEND says otherwise (`mock`, `off`).
  const kind = (): 'off' | 'real' | 'mock' =>
    process.env['KOKORO_BACKEND'] === undefined &&
    components.describe().find((c) => c.id === 'kokoro')?.state === 'installed'
      ? 'real'
      : config.audio.kokoroBackend;
  if (kind() !== config.audio.kokoroBackend) {
    logger.info(
      { component: 'kokoro' },
      'TTS enabled: the Kokoro component is installed on this host',
    );
  }
  const build = (backend: 'off' | 'real' | 'mock'): TtsBackend => {
    const { audio } = config;
    const spawn =
      backend === 'real' && audio.kokoroSidecarUrl === undefined
        ? sidecarSpawn('kokoro', config.patchHome, components)
        : undefined;
    return createKokoro({
      backend,
      logger: logger.child({ component: 'kokoro' }),
      onFirstChunk: (ms) => {
        const slowBefore = (firstChunkMs ?? 0) > 5000;
        firstChunkMs = ms;
        if (slowBefore !== ms > 5000) publishHost();
      },
      ...(audio.kokoroSidecarUrl !== undefined ? { sidecarUrl: audio.kokoroSidecarUrl } : {}),
      ...(audio.kokoroModelPath !== undefined ? { modelPath: audio.kokoroModelPath } : {}),
      ...(spawn ? { sidecarCwd: spawn.cwd, sidecarEnv: spawn.env, uvPath: spawn.uvPath } : {}),
      ...(backend === 'real' && audio.kokoroSidecarUrl === undefined
        ? { sidecarSocket: localSocketPath(config.patchHome, 'kokoro') }
        : {}),
    });
  };
  const kokoro = createFollowingKokoro({ wanted: kind, build });
  deps.lifecycle.own('kokoro', 'engines', () => kokoro.close());
  const backends: Record<TtsBackendId, TtsBackend> = { kokoro, ...deps.hosted };

  const voice = (id: TtsBackendId): string | undefined => {
    const chosen = settings[TTS_VOICE_SETTING[id]];
    if (chosen !== undefined) return chosen;
    const list = voices[id];
    return list !== undefined && 'voices' in list ? defaultTtsVoice(list.voices)?.id : undefined;
  };
  const router = createTtsRouter(
    backends,
    () => requireKnownTtsBackend(settings.ttsBackend),
    voice,
  );

  const refreshVoices = (): void => {
    for (const id of TtsBackendId.options) {
      const provider = id === 'kokoro' ? undefined : TTS_BACKEND_PROVIDER[id];
      if (provider !== undefined && !providerKeys.has(provider)) {
        if (voices[id] !== undefined) {
          delete voices[id];
          publishHost();
        }
        continue;
      }
      void deps
        .untilAnswered(() => backends[id].listVoices())
        .then((list) => {
          voices[id] = { voices: list };
        })
        .catch((err: Error) => {
          voices[id] = { error: err.message };
          logger.error(
            { component: 'tts', engine: id, err: err.message },
            'tts: voice list failed',
          );
        })
        .finally(publishHost);
    }
  };

  /** Synthesise a throwaway phrase and discard it, so the model is resident when a reply needs speaking. */
  const warm = async (): Promise<void> => {
    const synth = await kokoro.synthesize('Ready.');
    for await (const chunk of synth.iterator) {
      void chunk;
    }
  };
  // Never blocks readiness; the lazy spawn on first synth still works.
  const prewarm = (): void => {
    void warm().then(
      () => logger.info({ component: 'kokoro' }, 'kokoro sidecar pre-warmed'),
      (err: Error) =>
        logger.warn(
          { component: 'kokoro', err: err.message },
          'kokoro pre-warm failed (non-fatal)',
        ),
    );
  };
  refreshVoices();
  if (kokoro.kind === 'real') prewarm();
  const keepWarm = setInterval(() => {
    if (kokoro.kind !== 'real') return;
    void warm().catch((err: Error) => {
      logger.warn({ component: 'kokoro', err: err.message }, 'kokoro keep-warm failed');
    });
  }, KEEP_WARM_MS);
  keepWarm.unref();
  deps.lifecycle.own('kokoro keep-warm timer', 'work', () => clearInterval(keepWarm));

  return {
    router,
    backends,
    voice,
    voices: () => voices,
    firstChunkMs: () => firstChunkMs,
    refreshVoices,
    onComponentsSettled() {
      const changed = kokoro.refresh();
      if (changed === undefined) return;
      logger.info(
        { component: 'kokoro', backend: changed },
        'kokoro backend follows its component',
      );
      if (changed === 'real') prewarm();
    },
  };
}
