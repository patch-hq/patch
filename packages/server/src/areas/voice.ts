import type { FastifyInstance } from 'fastify';
import { verifyVoiceToken } from '@patch/auth';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import type { BuildOptions } from '../app.js';
import { type AudioCalls, registerAudioRelayRoute } from '../audio-relay.js';
import { registerTtsRoutes } from '../tts-routes.js';
import { registerVoiceNoteRoute } from '../voice/note.js';
import { registerVoiceTokenRoute } from '../voice/token.js';
import { registerVoiceprintRoutes } from '../voiceprint-routes.js';
import type { WsHub } from '../ws-hub.js';
import type { CoreArea } from './core.js';
import type { DevicesArea } from './devices.js';

export interface VoiceArea {
  /** Voice calls open right now. */
  audioCalls: AudioCalls;
}

/** Voice: minting a session, relaying its audio to the chat's host, ending a call, voice notes, read-aloud and voiceprints. */
export function buildVoiceArea(
  app: FastifyInstance,
  opts: BuildOptions,
  core: CoreArea,
  deps: { devices: DevicesArea; hub: WsHub },
): VoiceArea {
  const { log, registry, now, mintVoice, idGenerator, hostLink } = core;
  const { devices, hub } = deps;

  // Every session routes through the server, to whichever host the token mint
  // recorded it for: a host only dials out and is never the target of an inbound connection.
  const audioCalls = registerAudioRelayRoute(app, {
    refuseAway: core.refuseAway,
    logger: log.child({ component: 'audio-relay' }),
    router: devices.audioSessions,
    hostLink,
    verifyToken: async (token) => {
      const account = registry.getAccount();
      if (!account) throw new Error('no account to check a voice token against');
      return verifyVoiceToken({ publicKey: account.userPublicKey, token, nowMs: now() });
    },
    takeSpeech: devices.takeSpeech,
    opened: (surfaceId, chatId) => core.connections.surfaceCalls.openSession(surfaceId, chatId),
  });

  registerVoiceTokenRoute(app, {
    refuseAway: core.refuseAway,
    logger: log.child({ component: 'voice-token' }),
    registry,
    roster: core.store.roster,
    mintVoice,
    isHostOnline: (hostId) => hostLink.isOnline(hostId),
    hostProtocol: (hostId) => hostLink.protocolOf(hostId),
    recordSession: devices.audioSessions.record,
    nowMs: now,
  });

  // It round-trips the clip to the host that owns Whisper and
  // injects the transcript as a chat.input.
  registerVoiceNoteRoute(app, {
    logger: log.child({ component: 'voice-note' }),
    registry,
    roster: core.store.roster,
    hostLink,
    hostAsks: core.hostAsks,
    idGenerator,
    surfaceCalls: core.connections.surfaceCalls,
    ...(opts.voiceNoteTimeoutMs !== undefined
      ? { transcribeTimeoutMs: opts.voiceNoteTimeoutMs }
      : {}),
    ...(opts.directSpeechTimeoutMs !== undefined
      ? { directSpeechTimeoutMs: opts.directSpeechTimeoutMs }
      : {}),
  });
  registerVoiceprintRoutes(app, {
    refuseAway: core.refuseAway,
    logger: log.child({ component: 'voiceprint-routes' }),
    registry,
    hostLink,
    idGenerator,
    homeHostId: async () => (await core.chatState.open(SPECIAL_THREAD_IDS.manager))?.hostId ?? null,
  });
  registerTtsRoutes(app, {
    logger: log.child({ component: 'tts-routes' }),
    registry,
    roster: core.store.roster,
    hostLink,
    hosts: () => hub.hosts(),
    idGenerator,
  });

  return { audioCalls };
}
