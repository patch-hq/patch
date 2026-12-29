// Voiceprints for enrolment (spec/16 § Who is speaking, spec/03 § Voiceprints).
//
//   POST /api/voice/voiceprint      {pcm}  a recorded sample's voiceprint
//   GET  /api/voice/recent-voices          the voices devices heard lately
//
// Both round-trip one `patch.voiceprint.request` to the Manager's home host:
// device conversations run there, so that is where the voices were heard, and
// it is a host with the voice component. The server only relays; the profile
// itself is written by Settings through the shared settings like any other.
// NO FALLBACK: no home host, or an offline one, is a 503 saying so.

import type { FastifyInstance } from 'fastify';
import type { Registry } from './registry.js';
import type { HostAsks } from './host-asks.js';
import { senderOf } from './caller/caller.js';
import { authed, called } from './http/authed.js';

export interface VoiceprintRoutesDeps {
  registry: Registry;
  hostAsks: HostAsks;
  /** The Manager's home host, if one is set. */
  homeHostId: () => Promise<string | null>;
}

/** A voiceprint takes a fraction of a second; loading the model the first time, a few. */
export const VOICEPRINT_TIMEOUT_MS = 20_000;

/** Up to 30 s of 16 kHz PCM16, base64. */
export const VOICEPRINT_BODY_LIMIT = 2 * 1024 * 1024;

export function registerVoiceprintRoutes(app: FastifyInstance, deps: VoiceprintRoutesDeps): void {
  async function roundTrip(
    surfaceId: string,
    body: { op: 'embed'; pcm: string } | { op: 'recent' },
  ): Promise<{ status: number; payload: unknown }> {
    const hostId = await deps.homeHostId();
    if (hostId === null) {
      return {
        status: 503,
        payload: {
          error: 'no_home_host',
          message: 'No host is home to the Manager, so no voice device is running.',
        },
      };
    }
    const out = deps.hostAsks.unwrap(
      await deps.hostAsks.ask({
        peerId: hostId,
        surfaceId,
        timeoutMs: VOICEPRINT_TIMEOUT_MS,
        frame: (requestId) => ({ type: 'patch.voiceprint.request', requestId, hostId, ...body }),
      }),
      {
        what: 'voiceprint failed',
        statuses: { too_short: 400, voice_component_missing: 503 },
      },
    );
    if (!('answer' in out)) return { status: out.status, payload: out.refusal };
    const { answer } = out;
    return {
      status: 200,
      payload:
        body.op === 'embed'
          ? { voiceprint: answer.voiceprint, seconds: answer.seconds }
          : { recent: answer.recent ?? [] },
    };
  }

  app.post(
    '/api/voice/voiceprint',
    { bodyLimit: VOICEPRINT_BODY_LIMIT },
    authed<{ Body: { pcm?: unknown } }>(deps.registry, async (req, reply, auth) => {
      const pcm = req.body?.pcm;
      if (typeof pcm !== 'string' || pcm.length === 0) {
        return reply
          .code(400)
          .send({ error: 'invalid_input', message: 'pcm (base64 PCM16 at 16 kHz) is required' });
      }
      const r = await roundTrip(senderOf(auth), { op: 'embed', pcm });
      return reply.code(r.status).send(r.payload);
    }),
  );

  app.get(
    '/api/voice/recent-voices',
    called(async (req, reply, caller) => {
      const r = await roundTrip(senderOf(caller), { op: 'recent' });
      return reply.code(r.status).send(r.payload);
    }),
  );
}
