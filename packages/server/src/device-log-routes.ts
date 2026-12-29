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
import { called, surfaceAuthed } from './http/authed.js';
import type { PresenceTracker } from './presence.js';
import type { Registry } from './registry.js';
import type { SharedSettingsService } from './shared-settings/index.js';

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

/** The outcome of asking one surface for its log. */
export type DeviceLogOutcome =
  | { ok: true; content: string }
  | { ok: false; status: number; error: string; message: string };

export interface DeviceLogPuller {
  /** Developer logging is on for the account; nothing can be pulled while it is off. */
  enabled(): boolean;
  /** Whether the surface holds a live connection for this account. */
  live(accountId: string, surfaceId: string): boolean;
  /** Ask one connected surface for its log since `sinceMs` and wait for its upload. */
  pull(surfaceId: string, label: string, sinceMs: number): Promise<DeviceLogOutcome>;
}

const LOGGING_OFF = {
  ok: false,
  status: 409,
  error: 'developer_logging_off',
  message: 'developer logging is off: `patch settings set developer-logging on`',
} as const;

export function registerDeviceLogRoutes(
  app: FastifyInstance,
  deps: DeviceLogRoutesDeps,
): DeviceLogPuller {
  const waiting = new Map<string, Waiting>();
  const answerMs = deps.answerMs ?? DEVICE_LOG_ANSWER_MS;
  let seq = 0;

  const enabled = (): boolean => deps.settings.current().developerLogging === true;
  const live = (accountId: string, surfaceId: string): boolean =>
    deps.presence
      .snapshot()
      .some(
        (r) => r.accountId === accountId && r.surfaceId === surfaceId && r.status !== 'offline',
      );

  async function pull(
    surfaceId: string,
    label: string,
    sinceMs: number,
  ): Promise<DeviceLogOutcome> {
    if (!enabled()) return LOGGING_OFF;
    const requestId = deps.idGenerator ? deps.idGenerator() : `devlog-${Date.now()}-${seq++}`;
    const request: DeviceLogRequestEvent = { type: 'device.log_request', requestId, sinceMs };
    const answer = new Promise<Upload | 'timeout'>((resolve) => {
      const timer = setTimeout(() => {
        waiting.delete(requestId);
        resolve('timeout');
      }, answerMs);
      waiting.set(requestId, {
        surfaceId,
        resolve: (u) => {
          clearTimeout(timer);
          waiting.delete(requestId);
          resolve(u);
        },
      });
    });
    if (!deps.connections.sendToSurface(surfaceId, request)) {
      waiting.get(requestId)?.resolve({ error: `${label} has no open connection` });
      return {
        ok: false,
        status: 409,
        error: 'device_offline',
        message: `${label} has no open connection`,
      };
    }
    const result = await answer;
    if (result === 'timeout') {
      return {
        ok: false,
        status: 504,
        error: 'device_timeout',
        message: `${label} did not upload its log within ${answerMs / 1000}s (is it on a build with developer logging?)`,
      };
    }
    if ('error' in result) {
      return {
        ok: false,
        status: 502,
        error: 'device_failed',
        message: `${label}: ${result.error}`,
      };
    }
    deps.logger.info({ surfaceId, bytes: result.content.length }, 'device log pulled');
    return { ok: true, content: result.content };
  }

  app.post(
    '/api/devices/log-pull',
    called(async (req, reply, auth) => {
      const parsed = PullBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      const { device, sinceMs } = parsed.data;
      if (!enabled()) {
        return reply.code(LOGGING_OFF.status).send({
          error: LOGGING_OFF.error,
          message: LOGGING_OFF.message,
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
      const target = named.filter((s) => live(auth.accountId, s.surfaceId));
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
      const out = await pull(surface.surfaceId, device, sinceMs);
      if (!out.ok) return reply.code(out.status).send({ error: out.error, message: out.message });
      return reply.code(200).send({ device: surface.label, content: out.content });
    }),
  );

  app.post(
    '/api/devices/log-upload/:requestId',
    { bodyLimit: DEVICE_LOG_BODY_LIMIT },
    surfaceAuthed<{ Params: { requestId: string } }>(deps.registry, async (req, reply, auth) => {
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

  return { enabled, live, pull };
}
