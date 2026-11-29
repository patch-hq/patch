// Notification-related REST routes (group 11).
//
//  POST /api/auth/push/register    — JWT-authed; surface registers an Expo push token.
//  POST /api/speak-test            — JWT-authed; send one `chat.speak` to exactly one surface.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { z } from 'zod';
import { verifySurfaceCredential } from '@patch/auth';
import type { ChatInputEvent, ChatSpeakEvent } from '@patch/wire';
import type { Registry } from '../registry.js';
import type { HostLink } from '../host-link.js';
import type { PresenceTracker } from '../presence.js';
import type { WsHub } from '../ws-hub.js';

export interface NotificationRoutesDeps {
  logger: Logger;
  registry: Registry;
  hostLink: HostLink;
  presence: PresenceTracker;
  wsHub: WsHub;
  nowMs?: () => number;
  idGenerator?: () => string;
}

// Group 12 (LOW-2): tighten push token bounds. An Expo push token is
// `Expo[nent]PushToken[<id>]`, ~40-45 chars; cap at 4096 to make a multi-MB
// token attempt fail fast, and require the wrapper shape so a garbage value
// is rejected at registration rather than silently stored and only failing
// the first time a push is attempted (NO FALLBACK).
//
// The mobile client (apps/mobile/src/api/rest.ts) reports the originating
// platform alongside the token (`platform: 'android-expo'`). Accept it — a
// strict schema that rejected the field broke real device registration with a
// 400 (no token ever reached the registry, so the push channel could never
// deliver to a phone). We persist only the token; `platform` is informational.
const PushRegisterBody = z
  .object({
    token: z
      .string()
      .min(20)
      .max(4096)
      .regex(/^Expo(nent)?PushToken\[.+\]$/, 'not an Expo push token'),
    platform: z.string().min(1).max(64).optional(),
  })
  .strict();

// A way to hear a spoken alert on demand, to a surface you choose, without
// going through presence: `patch notify speak-test`. The chat names the host
// that synthesises the voice; the Manager thread always exists.
const SpeakTestBody = z
  .object({
    text: z.string().min(1).max(2000),
    surfaceId: z.string().min(1).optional(),
    kind: z.enum(['desktop', 'mobile']).optional(),
    chatId: z.string().min(1).default('thread_manager'),
  })
  .strict()
  .refine((b) => (b.surfaceId === undefined) !== (b.kind === undefined), {
    message: 'give exactly one of surfaceId or kind',
  });

async function requireAuth(
  req: FastifyRequest,
  registry: Registry,
): Promise<{ accountId: string; surfaceId: string }> {
  const generic = (): Error & { statusCode?: number } => {
    const e = new Error('unauthenticated') as Error & { statusCode?: number };
    e.statusCode = 401;
    return e;
  };
  const account = registry.getAccount();
  if (!account) throw generic();
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) throw generic();
  const jwt = authHeader.slice('Bearer '.length).trim();
  let claims;
  try {
    claims = await verifySurfaceCredential(jwt, { userPublicKey: account.userPublicKey });
  } catch {
    throw generic();
  }
  if (registry.isRevoked(claims.surface_id)) throw generic();
  return { accountId: account.accountId, surfaceId: claims.surface_id };
}

export function registerNotificationRoutes(
  app: FastifyInstance,
  deps: NotificationRoutesDeps,
): void {
  const now = (): number => (deps.nowMs ? deps.nowMs() : Date.now());

  // ---- POST /api/auth/push/register ----
  app.post('/api/auth/push/register', async (req, reply) => {
    let auth;
    try {
      auth = await requireAuth(req, deps.registry);
    } catch (e) {
      // Defensive: requireAuth only ever throws via its internal `generic()`
      // helper, which always sets `.statusCode = 401` — the `?? 401` fallback
      // is unreachable unless requireAuth's contract changes.
      return (
        reply
          /* v8 ignore next */
          .code((e as Error & { statusCode?: number }).statusCode ?? 401)
          .send({ error: (e as Error).message })
      );
    }
    const parsed = PushRegisterBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
    }
    deps.registry.registerPushToken({
      surfaceId: auth.surfaceId,
      accountId: auth.accountId,
      token: parsed.data.token,
      registeredAt: now(),
    });
    deps.logger.info({ surfaceId: auth.surfaceId }, 'push token registered');
    return reply.code(200).send({ ok: true });
  });

  // ---- POST /api/speak-test ----
  app.post('/api/speak-test', async (req, reply) => {
    let auth;
    try {
      auth = await requireAuth(req, deps.registry);
    } catch (e) {
      return reply.code(401).send({ error: (e as Error).message });
    }
    const parsed = SpeakTestBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
    }
    const body = parsed.data;
    // By id, exactly that surface. By kind, the most recently heard live one.
    const live = deps.presence
      .snapshot()
      .filter((r) => r.accountId === auth.accountId && r.status !== 'offline');
    const target =
      body.surfaceId !== undefined
        ? live.find((r) => r.surfaceId === body.surfaceId)
        : live
            .filter((r) => r.surfaceKind === body.kind)
            .sort((a, b) => b.lastHeartbeat - a.lastHeartbeat)[0];
    if (!target) {
      deps.logger.info(
        { surfaceId: body.surfaceId, kind: body.kind },
        'speak-test: no such live surface',
      );
      return reply.code(404).send({ error: 'no such live surface' });
    }
    const callId = `speak-test-${deps.idGenerator ? deps.idGenerator() : now()}`;
    const speak: ChatSpeakEvent = {
      type: 'chat.speak',
      callId,
      chatId: body.chatId,
      message: body.text,
    };
    if (!deps.wsHub.sendToSurface(target.surfaceId, speak)) {
      deps.logger.warn(
        { surfaceId: target.surfaceId, callId },
        'speak-test: surface has no open socket',
      );
      return reply.code(409).send({ error: 'surface has no open connection' });
    }
    deps.logger.info(
      { callId, surfaceId: target.surfaceId, surfaceKind: target.surfaceKind, chatId: body.chatId },
      'speak-test: chat.speak sent to one surface',
    );
    return reply.code(200).send({
      ok: true,
      callId,
      surfaceId: target.surfaceId,
      surfaceKind: target.surfaceKind,
    });
  });

  // ---- DELETE /api/auth/push/register ----
  // The device's master "Notifications off" switch: drop this surface's token so
  // no push is sent to it. Re-registering (POST) turns it back on.
  app.delete('/api/auth/push/register', async (req, reply) => {
    let auth;
    try {
      auth = await requireAuth(req, deps.registry);
    } catch (e) {
      return (
        reply
          /* v8 ignore next */
          .code((e as Error & { statusCode?: number }).statusCode ?? 401)
          .send({ error: (e as Error).message })
      );
    }
    const removed = deps.registry.removePushTokenForSurface(auth.surfaceId);
    deps.logger.info({ surfaceId: auth.surfaceId, removed }, 'push token unregistered');
    return reply.code(200).send({ ok: true, removed });
  });
}

/**
 * Hook for voice devices (group 23 will own the WSS; for now this is the
 * named entry point so other code can reach it). Routes a transcript into
 * the speakers thread with the originating deviceId attached.
 */
export function routeVoiceDeviceTranscript(opts: {
  deviceId: string;
  transcript: string;
  hostLink: HostLink;
  idGenerator?: () => string;
}): void {
  const localId = `vd-${opts.deviceId}-${opts.idGenerator ? opts.idGenerator() : Date.now()}`;
  const event: ChatInputEvent = {
    type: 'chat.input',
    chatId: 'thread_speakers',
    message: opts.transcript,
    localId,
    source: { kind: 'voice-device', deviceId: opts.deviceId },
  };
  opts.hostLink.send(`voice-device:${opts.deviceId}`, event);
}
