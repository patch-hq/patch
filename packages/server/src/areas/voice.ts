import type { FastifyInstance } from 'fastify';
import { VoiceEndCallRequestEvent } from '@patch/wire';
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
  const { log, registry, now, secret, idGenerator, hostLink } = core;
  const { hub, devices, managerHome } = deps;

  // A closing page ends its call: the browser lets a `keepalive` request
  // outlive the page, which a socket frame does not. It is the request the
  // surface would have sent on its socket, recorded the same way.
  app.post(
    '/api/voice/end',
    authed(registry, async (req, reply, auth) => {
      const body = VoiceEndCallRequestEvent.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
      await hub.relayLegacyCallEnd(auth.surfaceId, body.data);
      return reply.code(200).send({ ok: true });
    }),
  );

  // Every session routes through the server, to whichever host the token mint
  // recorded it for: a host only dials out and is never the target of an inbound connection.
  const audioCalls = registerAudioRelayRoute(app, {
    logger: log.child({ component: 'audio-relay' }),
    router: devices.audioSessions,
    hostLink,
    audioRelayHostFor: (hostId) => hub.audioRelayHost(hostId),
    takeSpeech: devices.takeSpeech,
  });

  // The internal token is the HMAC secret; surfaces present the minted token to
  // the host's audio socket, where the same secret verifies.
  if (secret !== undefined) {
    registerVoiceTokenRoute(app, {
      logger: log.child({ component: 'voice-token' }),
      registry,
      roster: core.store.roster,
      internalToken: secret,
      isHostOnline: (hostId) => hostLink.isOnline(hostId),
      recordSessionHost: (sessionId, hostId) => devices.audioSessions.record(sessionId, hostId),
      noteSession: (surfaceId, chatId) =>
        core.connections.surfaceCalls.noteSession(surfaceId, chatId),
      nowMs: now,
    });
  }

  // Needs no secret: it round-trips the clip to the host that owns Whisper and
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
