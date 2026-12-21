import type { FastifyInstance } from 'fastify';
import type { BuildOptions } from '../app.js';
import { registerAudioRelayRoute } from '../audio-relay.js';
import { authed } from '../http/authed.js';
import type { ManagerHome } from '../manager-home.js';
import { registerTtsRoutes } from '../tts-routes.js';
import { registerVoiceNoteRoute } from '../voice/note.js';
import { registerVoiceTokenRoute } from '../voice/token.js';
import { registerVoiceprintRoutes } from '../voiceprint-routes.js';
import type { WsHub } from '../ws-hub.js';
import type { CoreArea } from './core.js';
import type { DevicesArea } from './devices.js';

export interface VoiceArea {
  /** Voice calls open right now. */
  audioCalls: { active(): number };
}

/** Voice: minting a session, relaying its audio to the chat's host, ending a call, voice notes, read-aloud and voiceprints. */
export function buildVoiceArea(
  app: FastifyInstance,
  opts: BuildOptions,
  core: CoreArea,
  deps: { hub: WsHub; devices: DevicesArea; managerHome: ManagerHome },
): VoiceArea {
  const { log, registry, now, mintVoice, idGenerator, hostLink } = core;
  const { hub, devices, managerHome } = deps;

  // Every session routes through the server, to whichever host the token mint
  // recorded it for: a host only dials out and is never the target of an inbound connection.
  const audioCalls = registerAudioRelayRoute(app, {
    logger: log.child({ component: 'audio-relay' }),
    router: devices.audioSessions,
    hostLink,
    takeSpeech: devices.takeSpeech,
  });

  registerVoiceTokenRoute(app, {
    logger: log.child({ component: 'voice-token' }),
    registry,
    roster: core.store.roster,
    mintVoice,
    isHostOnline: (hostId) => hostLink.isOnline(hostId),
    recordSessionHost: (sessionId, hostId) => devices.audioSessions.record(sessionId, hostId),
    noteSession: (surfaceId, chatId) =>
      core.connections.surfaceCalls.noteSession(surfaceId, chatId),
    nowMs: now,
  });

  // It round-trips the clip to the host that owns Whisper and
  // injects the transcript as a chat.input.
  registerVoiceNoteRoute(app, {
    logger: log.child({ component: 'voice-note' }),
    registry,
    roster: core.store.roster,
    hostLink,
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
    logger: log.child({ component: 'voiceprint-routes' }),
    registry,
    hostLink,
    idGenerator,
    homeHostId: () => managerHome.current(),
  });
  registerTtsRoutes(app, {
    logger: log.child({ component: 'tts-routes' }),
    registry,
    roster: core.store.roster,
    hostLink,
    idGenerator,
  });

  return { audioCalls };
}
