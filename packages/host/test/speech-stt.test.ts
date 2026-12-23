import { afterEach, describe, expect, it, vi } from 'vitest';
import { pino } from 'pino';
import { createStt, type SttDeps } from '../src/speech/stt.js';
import { sidecarSpawn } from '../src/sidecar.js';
import { ElevenLabsScribeBackend } from '../src/audio/elevenlabs-stt.js';
import { DeepgramTranscribeBackend } from '../src/audio/hosted-stt.js';
import { GroqWhisperBackend, UnconfiguredWhisperBackend } from '../src/audio/whisper.js';
import { createLifecycle } from '../src/hostLifecycle.js';

const logger = pino({ level: 'silent' });

function deps(
  speechBackend: 'off' | 'mock',
  choice: { speechToText: string },
): {
  deps: SttDeps;
  state: { speechBackend?: string };
  lifecycle: ReturnType<typeof createLifecycle>;
} {
  const state: { speechBackend?: string } = { speechBackend };
  const lifecycle = createLifecycle({});
  return {
    state,
    lifecycle,
    deps: {
      config: { patchHome: '/nowhere', audio: { whisperBackend: speechBackend } },
      components: { describe: () => [], runtimeDir: (id: string) => `/rt/${id}` },
      providerKeys: { has: () => true, source: () => 'key' },
      voice: { isArtifact: false, installed: () => true, loc: () => ({}) },
      hostState: { get: () => state, update: (p: object) => Object.assign(state, p) },
      settings: { voiceConfig: choice, meetingTranscriptionModel: '' },
      lifecycle,
      logger,
    } as unknown as SttDeps,
  };
}

afterEach(() => vi.restoreAllMocks());

describe('sidecarSpawn', () => {
  it('names the sidecar dir, its venv, this version of its source and a uv', () => {
    vi.stubEnv('KOKORO_SIDECAR_CWD', '/side/kokoro');
    const s = sidecarSpawn('kokoro', '/home', { runtimeDir: (id) => `/rt/${id}` });
    expect(s.cwd).toBe('/side/kokoro');
    expect(s.env).toEqual({ UV_PROJECT_ENVIRONMENT: '/rt/kokoro', PYTHONPATH: '/side/kokoro/src' });
    expect(s.uvPath).toMatch(/uv$/);
    vi.unstubAllEnvs();
  });
});

describe('speech to text engines', () => {
  it('a mock host stays on its mock engine, which answers every engine choice', async () => {
    const { deps: d, state } = deps('mock', { speechToText: 'groq' });
    const stt = await createStt(d);
    const first = stt.current();
    expect(first).not.toBeInstanceOf(UnconfiguredWhisperBackend);
    stt.repick();
    expect(stt.current()).toBe(first);
    expect(state.speechBackend).toBe('mock');
    for (const engine of ['groq', 'elevenlabs', 'deepgram', 'parakeet', 'whisper'] as const) {
      expect(stt.resolve(engine)).toBe(first);
    }
    expect(stt.facts({ hostName: 'h', voiceKeys: {}, localEngines: {} } as never)).toMatchObject({
      voiceKeys: { groq: true, elevenlabs: true },
      localEngines: { whisper: true, parakeet: true },
    });
  });

  it('two quick repicks close each replaced engine once, and only after the swaps before it', async () => {
    const { deps: d, lifecycle } = deps('off', { speechToText: 'groq' });
    const closes: string[] = [];
    vi.spyOn(GroqWhisperBackend.prototype, 'close').mockImplementation(async () => {
      closes.push('groq');
    });
    vi.spyOn(ElevenLabsScribeBackend.prototype, 'close').mockImplementation(async () => {
      closes.push('elevenlabs');
    });
    const stt = await createStt(d);
    stt.repick();
    expect(stt.current()).toBeInstanceOf(GroqWhisperBackend);
    (d.settings.voiceConfig as { speechToText: string }).speechToText = 'elevenlabs';
    stt.repick();
    expect(stt.current()).toBeInstanceOf(ElevenLabsScribeBackend);
    await lifecycle.close();
    expect(closes).toEqual(['groq', 'elevenlabs']);
  });

  it('Deepgram is a host engine for the Local agent: picked, saved and read with the account key', async () => {
    const { deps: d, state } = deps('off', { speechToText: 'deepgram' });
    const stt = await createStt(d);
    stt.repick();
    expect(stt.current()).toBeInstanceOf(DeepgramTranscribeBackend);
    expect(state.speechBackend).toBe('deepgram');
    expect(stt.resolve('deepgram')).toBe(stt.current());
  });
});
