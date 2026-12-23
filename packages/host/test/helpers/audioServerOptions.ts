import pino from 'pino';
import { sharedDevice } from './sharedDevice.js';
import {
  DEFAULT_CALL_MODE,
  DEFAULT_VOICE_AGENT,
  DEFAULT_VOICE_CONFIG,
  type VoiceHostFacts,
} from '@patch/wire/audio';
import type { AudioServerOptions } from '../../src/audio/server.js';
import { createKokoro } from '../../src/audio/kokoro.js';
import { hasKey } from '../../src/audio/keySource.js';
import { MockVad } from '../../src/audio/vad.js';
import { createWhisper } from '../../src/audio/whisper.js';
import { makeCalls } from './calls.js';
import { AUDIO_SOCKET } from './audioSocket.js';

/** What a host with the keys these options carry and every on-device engine would report about itself. */
function factsFor(o: AudioServerOptions): VoiceHostFacts {
  const has = (k: AudioServerOptions['geminiApiKey']): boolean => hasKey(k);
  return {
    hostName: 'this host',
    voiceKeys: {
      gemini: has(o.geminiApiKey),
      openai: has(o.openaiApiKey),
      groq: true,
      elevenlabs: has(o.elevenLabsApiKey),
      deepgram: has(o.deepgramApiKey),
      assemblyai: true,
      anthropic: has(o.anthropicApiKey),
    },
    localEngines: { whisper: true, parakeet: true, kokoro: true },
  };
}

/**
 * Complete audio server options with test values: a mock voice pipeline, every
 * chat existing, default settings. A test overrides only what it is about.
 */
export function audioServerOptions(
  accountPublicKey: string,
  overrides: Partial<AudioServerOptions> = {},
): AudioServerOptions {
  const logger = overrides.logger ?? pino({ level: 'silent' });
  const base: AudioServerOptions = {
    socketPath: AUDIO_SOCKET,
    logger,
    accountPublicKey,
    calls: makeCalls().calls,
    whisper: createWhisper({ backend: 'mock', logger }),
    tts: createKokoro({ backend: 'mock', logger }),
    makeVad: () => new MockVad(),
    submitUserTurn: async () => 'mock reply',
    chatExists: () => true,
    maxConcurrentSessions: 4,
    getVoiceConfig: () => DEFAULT_VOICE_CONFIG,
    getVoiceAgent: () => DEFAULT_VOICE_AGENT,
    getVoiceTones: () => ({}),
    getCallMode: () => DEFAULT_CALL_MODE,
    getTtsBackend: () => 'kokoro',
    resolveSpeechToText: () => merged.whisper,
    voiceFacts: () => factsFor(merged),
    deviceVoice: () => sharedDevice(),
  };
  const merged: AudioServerOptions = { ...base, ...overrides };
  return merged;
}
