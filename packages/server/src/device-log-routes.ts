// A paired device's developer log, pulled on request (spec/21 § Developer
// logging). `POST /api/devices/log-pull` asks one named surface to upload its
// log and waits for it; the surface answers with
// `POST /api/devices/log-upload/:requestId`. Refused while `developerLogging`
// is off. NO FALLBACK: an offline, silent or failing device is reported as
// exactly that.

import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { DeviceLogRequestEvent } from '@patch/wire';
import type { SurfaceConnections } from './areas/connections.js';
import { authed } from './http/authed.js';
import type { PresenceTracker } from './presence.js';
import type { Registry } from './registry.js';
import type { SharedSettingsService } from './shared-settings.js';

/** A surface's own cap on what it uploads; the body limit leaves room for JSON escaping. */
export const DEVICE_LOG_MAX_BYTES = 24 * 1024 * 1024;
const DEVICE_LOG_BODY_LIMIT = 2 * DEVICE_LOG_MAX_BYTES;
export const DEVICE_LOG_ANSWER_MS = 60_000;

const PullBody = z
  .object({ device: z.string().min(1), sinceMs: z.number().int().nonnegative() })
  .strict();
const UploadBody = z
  .object({ content: z.string().max(DEVICE_LOG_MAX_BYTES) })
  .strict()
  .or(z.object({ error: z.string().min(1) }).strict());

type Upload = { content: string } | { error: string };

interface Waiting {
  surfaceId: string;
  resolve: (u: Upload) => void;
}

export interface DeviceLogRoutesDeps {
  logger: Logger;
  registry: Registry;
  presence: PresenceTracker;
  connections: SurfaceConnections;
  settings: Pick<SharedSettingsService, 'current'>;
  idGenerator?: () => string;
  answerMs?: number;
}

export function registerDeviceLogRoutes(app: FastifyInstance, deps: DeviceLogRoutesDeps): void {
  const waiting = new Map<string, Waiting>();
  const answerMs = deps.answerMs ?? DEVICE_LOG_ANSWER_MS;
  let seq = 0;

  app.post(
    '/api/devices/log-pull',
    authed(deps.registry, async (req, reply, auth) => {
      const parsed = PullBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      const { device, sinceMs } = parsed.data;
      if (deps.settings.current().developerLogging !== true) {
        return reply.code(409).send({
          error: 'developer_logging_off',
          message: 'developer logging is off: `patch settings set developer-logging on`',
        });
      }
      const named = deps.registry
        .listSurfaces()
        .filter((s) => s.revoked !== true && s.label.toLowerCase() === device.toLowerCase());
      if (named.length === 0) {
        return reply
          .code(404)
          .send({ error: 'no_such_device', message: `no device named "${device}"` });
      }
      const live = new Set(
        deps.presence
          .snapshot()
          .filter((r) => r.accountId === auth.accountId && r.status !== 'offline')
          .map((r) => r.surfaceId),
      );
      const target = named.filter((s) => live.has(s.surfaceId));
      if (target.length !== 1) {
        return reply.code(409).send({
          error: target.length === 0 ? 'device_offline' : 'device_ambiguous',
          message:
            target.length === 0
              ? `${device} is not connected`
              : `${target.length} connected devices are named "${device}"`,
        });
      }
      const surface = target[0]!;
      const requestId = deps.idGenerator ? deps.idGenerator() : `devlog-${Date.now()}-${seq++}`;
      const request: DeviceLogRequestEvent = { type: 'device.log_request', requestId, sinceMs };
      const answer = new Promise<Upload | 'timeout'>((resolve) => {
        const timer = setTimeout(() => {
          waiting.delete(requestId);
          resolve('timeout');
        }, answerMs);
        waiting.set(requestId, {
          surfaceId: surface.surfaceId,
          resolve: (u) => {
            clearTimeout(timer);
            waiting.delete(requestId);
            resolve(u);
          },
        });
      });
      if (!deps.connections.sendToSurface(surface.surfaceId, request)) {
        waiting.get(requestId)?.resolve({ error: `${device} has no open connection` });
        return reply
          .code(409)
          .send({ error: 'device_offline', message: `${device} has no open connection` });
      }
      const result = await answer;
      if (result === 'timeout') {
        return reply.code(504).send({
          error: 'device_timeout',
          message: `${device} did not upload its log within ${answerMs / 1000}s (is it on a build with developer logging?)`,
        });
      }
      if ('error' in result) {
        return reply
          .code(502)
          .send({ error: 'device_failed', message: `${device}: ${result.error}` });
      }
      deps.logger.info(
        { surfaceId: surface.surfaceId, bytes: result.content.length },
        'device log pulled',
      );
      return reply.code(200).send({ device: surface.label, content: result.content });
    }),
  );

  app.post(
    '/api/devices/log-upload/:requestId',
    { bodyLimit: DEVICE_LOG_BODY_LIMIT },
    authed<{ Params: { requestId: string } }>(deps.registry, async (req, reply, auth) => {
      const parsed = UploadBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      const w = waiting.get(req.params.requestId);
      if (!w || w.surfaceId !== auth.surfaceId) {
        return reply.code(404).send({ error: 'no_such_request' });
      }
      w.resolve(parsed.data);
      return reply.code(200).send({ ok: true });
    }),
  );
}
