import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  CHECK_PROTOCOL,
  CheckChallengeBody,
  type CheckChallengeAnswer,
  type CheckedDecision,
  type CheckState,
} from '@patch/wire';
import type { Level } from '@patch/wire/access';
import { administratorVouches, type AdministratorsFolder } from '../administrator.js';
import { surfaceAuthed } from '../http/authed.js';
import type { Registry } from '../registry.js';
import type { CheckDevices } from './devices.js';
import type { CheckGate } from './gate.js';
import type { Subject } from './subject.js';

export interface CheckRoutesDeps {
  registry: Registry;
  gate: CheckGate;
  devices: CheckDevices;
  /** What an answer to this waiting card is a check of, or undefined when it is not waiting. */
  answerSubject: (
    requestId: string,
    decision: CheckedDecision,
    level: Level | undefined,
  ) => Subject | undefined;
  now: () => number;
  administrator?: AdministratorsFolder;
}

const ResetBody = z.object({ code: z.string().min(1) }).strict();

export function registerCheckRoutes(app: FastifyInstance, deps: CheckRoutesDeps): void {
  const { registry, gate, devices, now } = deps;
  let lastResetAt = 0;

  app.get(
    '/api/check/state',
    surfaceAuthed(registry, async (_req, _reply, caller): Promise<CheckState> => {
      return {
        protocol: CHECK_PROTOCOL,
        required: gate.required(),
        setUp: false,
        broken: devices.broken,
        enrolled: devices.get(caller.surfaceId) !== undefined,
        devices: devices
          .list()
          .map(({ surfaceId, kind, label, addedAt }) => ({ surfaceId, kind, label, addedAt })),
        requests: [],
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
    gate.forget();
    return { ok: true };
  });
}
