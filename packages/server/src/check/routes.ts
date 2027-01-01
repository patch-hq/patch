import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  CHECK_PROTOCOL,
  CheckChallengeBody,
  CheckRequestBody,
  type CheckChallengeAnswer,
  type CheckedDecision,
  type CheckState,
} from '@patch/wire';
import type { Level } from '@patch/wire/access';
import { administratorVouches, type AdministratorsFolder } from '../administrator.js';
import { surfaceAuthed } from '../http/authed.js';
import type { Registry } from '../registry.js';
import type { SurfaceConnections } from '../areas/connections.js';
import type { CheckDevices, DeviceRow } from './devices.js';
import type { CheckGate } from './gate.js';
import type { JoinRequests } from './requests.js';
import type { Subject } from './subject.js';

export interface CheckRoutesDeps {
  registry: Registry;
  gate: CheckGate;
  devices: CheckDevices;
  requests: JoinRequests;
  /** What a device is called where a person decides about it: the server's own record, never what the device says now. */
  labelOf: (surfaceId: string) => string;
  connections: Pick<SurfaceConnections, 'sendToAll'>;
  /** What an answer to this waiting card is a check of, or undefined when it is not waiting. */
  answerSubject: (
    requestId: string,
    decision: CheckedDecision,
    level: Level | undefined,
  ) => Subject | undefined;
  now: () => number;
  log: { info(obj: object, msg: string): void };
  administrator?: AdministratorsFolder;
}

const ResetBody = z.object({ code: z.string().min(1) }).strict();

export function registerCheckRoutes(app: FastifyInstance, deps: CheckRoutesDeps): void {
  const { registry, gate, devices, requests, connections, now, log } = deps;
  let lastResetAt = 0;

  app.get(
    '/api/check/state',
    surfaceAuthed(registry, async (_req, _reply, caller): Promise<CheckState> => {
      return {
        protocol: CHECK_PROTOCOL,
        required: gate.required(),
        setUp: devices.setUp,
        broken: devices.broken,
        enrolled: devices.get(caller.surfaceId) !== undefined,
        devices: devices
          .list()
          .map(({ surfaceId, kind, label, addedAt }) => ({ surfaceId, kind, label, addedAt })),
        requests: requests.list(),
      };
    }),
  );

  app.post(
    '/api/check/challenge',
    surfaceAuthed(registry, async (req, reply, caller) => {
      const body = CheckChallengeBody.safeParse(req.body);
      if (!body.success) {
        return reply.code(400).send({ error: 'invalid_input', message: body.error.message });
      }
      if (body.data.for === 'join') {
        return {
          required: true,
          ...gate.challenge(caller.surfaceId, { for: 'join', value: {} }),
        } satisfies CheckChallengeAnswer;
      }
      const subject = deps.answerSubject(body.data.requestId, body.data.decision, body.data.level);
      if (!subject)
        return reply
          .code(404)
          .send({ error: 'not_found', message: 'nothing waits for that answer' });
      if (!gate.required()) return { required: false } satisfies CheckChallengeAnswer;
      return {
        required: true,
        ...gate.challenge(caller.surfaceId, subject),
      } satisfies CheckChallengeAnswer;
    }),
  );

  app.post(
    '/api/check/requests',
    surfaceAuthed(registry, async (req, reply, caller) => {
      const body = CheckRequestBody.safeParse(req.body);
      if (!body.success) {
        return reply.code(400).send({ error: 'invalid_input', message: body.error.message });
      }
      const key = await gate.join(caller.surfaceId, body.data.proof);
      if ('error' in key) return reply.code(403).send(key);
      const request = requests.add(caller.surfaceId, deps.labelOf(caller.surfaceId), key);
      if (request === 'too_many') {
        return reply.code(429).send({ error: 'too_many', message: 'too many devices are waiting' });
      }
      connections.sendToAll({
        type: 'check.device_requested',
        id: request.id,
        label: request.label,
        kind: key.kind,
        expiresAt: request.expiresAt,
      });
      return { id: request.id, expiresAt: request.expiresAt };
    }),
  );

  type One = { Params: { id: string } };
  app.post<One>(
    '/api/check/requests/:id/allow',
    surfaceAuthed<One>(registry, async (req, reply) => {
      const request = requests.get(req.params.id);
      if (!request) return reply.code(404).send({ error: 'not_found', message: 'no such request' });
      if (registry.isSurfaceRevoked(request.surfaceId)) {
        requests.end(request.id, 'denied');
        return reply.code(404).send({ error: 'not_found', message: 'that device is gone' });
      }
      devices.add({
        ...request.key,
        surfaceId: request.surfaceId,
        label: request.label,
        addedAt: now(),
      } as DeviceRow);
      requests.end(request.id, 'allowed');
      log.info(
        { surfaceId: request.surfaceId, kind: request.key.kind },
        'a device was allowed to approve',
      );
      return { ok: true };
    }),
  );

  app.post<One>(
    '/api/check/requests/:id/deny',
    surfaceAuthed<One>(registry, async (req, reply) => {
      if (!requests.end(req.params.id, 'denied')) {
        return reply.code(404).send({ error: 'not_found', message: 'no such request' });
      }
      return { ok: true };
    }),
  );

  app.post('/api/check/reset', async (req, reply) => {
    const body = ResetBody.safeParse(req.body);
    if (!body.success || !administratorVouches(body.data.code, lastResetAt, deps.administrator)) {
      return reply.code(403).send({
        error: 'needs_administrator',
        message:
          "Resetting the check needs this machine's administrator. Run `patch-server device-check reset` here.",
      });
    }
    lastResetAt = now();
    devices.reset();
    requests.endAll();
    gate.forget();
    return { ok: true };
  });
}
