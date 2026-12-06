// The host's audio server (voice sessions on :3003/audio/<sessionId>): what it
// reads from the host's settings, the speech stack it runs on, and the chats
// and tools a call reaches.

import { join } from 'node:path';
import type { Logger } from 'pino';
import { isReservedSpecialThread, type WireEvent } from '@patch/wire';
import {
  startAudioServer,
  type AudioServerHandle,
  type AudioServerOptions,
} from './audio/server.js';
import type { ChatVoice } from './audio/chatVoice.js';
import { ElevenLabsAgentRegistry } from './audio/elevenlabs-registry.js';
import type { RecentVoices, SpeakerId } from './audio/speakerId.js';
import type { VoiceCatalogStore } from './audio/voiceCatalog.js';
import type { Daemon } from './chatRunner.js';
import type { HostConfig } from './config.js';
import type { HostLifecycle } from './hostLifecycle.js';
import type { HostSettings } from './hostSettings.js';
import type { MetaStore } from './meta.js';
import type { ProviderKeyStore } from './providerKeys.js';
import type { Speech } from './speech/index.js';
import { CALL_SWITCHED_LINE } from '@patch/wire/audio';

/** What the audio server is given that the host builds elsewhere, unchanged. */
type Passthrough = Required<
  Pick<
    AudioServerOptions,
    | 'voiceFacts'
    | 'loadTurnDetector'
    | 'claudeSubscription'
    | 'managerVoice'
    | 'voiceToolbox'
    | 'providerLimits'
  >
>;

export interface AudioHostDeps extends Passthrough, Pick<AudioServerOptions, 'geminiWsCtor'> {
  config: Pick<HostConfig, 'patchHome' | 'internalToken' | 'audio'>;
  logger: Logger;
  settings: HostSettings;
  speech: Speech;
  daemon: Pick<Daemon, 'chatState' | 'permissions' | 'voice'>;
  metaStore: Pick<MetaStore, 'read'>;
  providerKeys: ProviderKeyStore;
  voiceCatalog: Pick<VoiceCatalogStore, 'entry'>;
  chatVoice: ChatVoice;
  speakerId: Pick<SpeakerId, 'available' | 'embed' | 'warm'>;
  recentVoices: RecentVoices;
  emit: (event: WireEvent) => void;
  lifecycle: Pick<HostLifecycle, 'own'>;
}

export async function startAudioHost(deps: AudioHostDeps): Promise<AudioServerHandle> {
  const { config, settings, speech, daemon, providerKeys, chatVoice, speakerId, emit } = deps;
  const server = await startAudioServer({
    ...(deps.geminiWsCtor ? { geminiWsCtor: deps.geminiWsCtor } : {}),
    host: config.audio.host,
    port: config.audio.port,
    logger: deps.logger.child({ component: 'audio' }),
    internalToken: config.internalToken,
    // Forwards to whichever engine is current, so installing the speech model
    // reaches voice sessions too, without a restart.
    whisper: speech.stt.whisper,
    // Every place that speaks goes through this: calls, house speakers and
    // announcements take whichever engine Settings chose.
    tts: speech.tts.router,
    makeVad: speech.vad.makeVad,
    maxConcurrentSessions: config.audio.maxConcurrentSessions,
    // A voice session must bind to a chat that exists: live, or resumable from
    // disk. A special thread exists only on the host that runs it (spec/06 §
    // Where special threads run): another host's leftover copy takes no session.
    chatExists: (chatId) =>
      (settings.runsManager || !isReservedSpecialThread(chatId)) &&
      (daemon.chatState.has(chatId) || deps.metaStore.read(chatId) !== undefined),
    // A voice-device session opening or closing drives the "mid-session" pill on
    // every surface. Devices are known to the server, not to hosts, so the pill
    // names the device by its id.
    onDeviceSession: (deviceId, active) => {
      emit({ type: 'device.session', deviceId, name: deviceId, active });
    },
    // A call can move between devices: every surface learns a call is live on
    // this chat and can offer to take it.
    onCallSession: (info) => {
      emit({ type: 'voice.call', ...info, surfaceKind: String(info.surfaceKind) });
    },
    submitUserTurn: (turn) => chatVoice.submitUserTurn(turn),
    // A spoken yes/no mid-call resolves the focused chat's outstanding permission.
    getPendingPermission: (chatId) => daemon.permissions.pendingFor(chatId),
    resolvePermission: (requestId, approve) =>
      daemon.permissions.respond({ requestId, decision: approve ? 'approve' : 'deny' }),
    // Read per utterance, so a settings change applies to the next one in an open session.
    getTtsVoice: () => speech.tts.voice(settings.ttsBackend),
    getVoiceConfig: () => settings.voiceConfig,
    resolveSpeechToText: speech.stt.resolve,
    getCallMode: () => settings.callMode,
    voiceFacts: deps.voiceFacts,
    getTtsBackend: () => settings.ttsBackend,
    ttsFor: (id) => speech.tts.backends[id],
    loadTurnDetector: deps.loadTurnDetector,
    getVoiceAgent: () => settings.voiceAgent,
    getVoiceTones: () => settings.voiceTones,
    getVoiceCatalog: (provider) => deps.voiceCatalog.entry(provider),
    getDeviceDictation: () => settings.deviceDictation,
    geminiApiKey: () => providerKeys.get('gemini'),
    groqApiKey: () => providerKeys.get('groq'),
    anthropicApiKey: () => providerKeys.get('anthropic'),
    anthropicWorkspaceId: () => providerKeys.anthropicWorkspace(),
    claudeSubscription: deps.claudeSubscription,
    deepgramApiKey: () => providerKeys.get('deepgram'),
    elevenlabsApiKey: () => providerKeys.get('elevenlabs'),
    ...(speech.stt.liveRecognizer ? { liveRecognizer: speech.stt.liveRecognizer } : {}),
    openaiApiKey: () => providerKeys.get('openai'),
    elevenLabsApiKey: () => providerKeys.get('elevenlabs'),
    elevenLabsAgents: new ElevenLabsAgentRegistry(
      join(config.patchHome, 'elevenlabs-agents.json'),
      deps.logger,
    ),
    // The voice agent's tools the host answers and the chat's start context, the
    // same for every provider.
    voiceAgentLink: chatVoice.link,
    getVoiceInstructions: () => settings.voiceInstructions,
    getVideoSharpness: () => settings.videoSharpness,
    getCallCostLimits: () => settings.callCostLimits,
    managerVoice: deps.managerVoice,
    voiceToolbox: deps.voiceToolbox,
    // A device is heard by whoever is in the room.
    deviceVoice: () => ({
      profiles: () => settings.voiceProfiles,
      guestPrompt: () => settings.voiceGuestPrompt,
      threshold: () => settings.voiceMatchThreshold,
      ...(speakerId.available()
        ? { embed: (pcm: Int16Array) => speakerId.embed(pcm), warm: () => speakerId.warm() }
        : {}),
      recent: deps.recentVoices,
    }),
    people: () => ({ profiles: settings.voiceProfiles, guestPrompt: settings.voiceGuestPrompt }),
    makeTimeline: (init) => chatVoice.makeTimeline(init),
    onCallStarted: (init) => chatVoice.callStarted(init),
    onProviderSessionSwitched: (info) => chatVoice.providerSessionSwitched(info),
    onCallEnded: (info) => chatVoice.callEnded(info),
    providerLimits: deps.providerLimits,
    onCallRefused: (info) => chatVoice.callRefused(info),
    onCallSwitched: (chatId) => daemon.voice.recordCallNote(chatId, CALL_SWITCHED_LINE),
  });
  deps.lifecycle.own('audio server', 'edges', () => server.close());
  return server;
}
