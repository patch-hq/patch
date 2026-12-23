// Timers REST (spec/16 § Timers and alarms): the same store the voice and the agents use,
// read and driven by the apps, and by a screen or device with its own token.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { TimersRequestEvent } from '@patch/wire';
import type { TimerService } from './timers.js';

const ActionBody = TimersRequestEvent.omit({ type: true, requestId: true, deviceId: true });

export function registerTimerRoutes(app: FastifyInstance, deps: { timers: TimerService }): void {
  app.post('/api/timers', async (req, reply) => {
    const parsed = ActionBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
    }
    const outcome = deps.timers.handle({
      type: 'timers.request',
      requestId: 'rest',
      ...parsed.data,
    });
    // A refusal is the error the surface shows, in the words the voice would say.
    if (!outcome.ok) return reply.code(409).send({ error: outcome.message });
    return reply.code(200).send(outcome);
  });
}

export type TimerActionBody = z.infer<typeof ActionBody>;
