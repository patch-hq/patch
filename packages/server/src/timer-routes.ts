// Timers REST (spec/16 § Timers and alarms): the same store the voice and the agents use,
// read and driven by the apps. Auth is the surface credential, as the notification log.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isDeviceSurfaceKind, verifySurfaceCredential } from '@patch/auth';
import { TimersRequestEvent } from '@patch/wire';
import type { Registry } from './registry.js';
import type { TimerService } from './timers.js';

const ActionBody = TimersRequestEvent.omit({ type: true, requestId: true, deviceId: true });

export function registerTimerRoutes(
  app: FastifyInstance,
  deps: { registry: Registry; timers: TimerService },
): void {
  const authed = async (header: string | undefined): Promise<boolean> => {
    const account = deps.registry.getAccount();
    if (!account || !header?.startsWith('Bearer ')) return false;
    try {
      // A screen drives its own timers with its device token, which carries no
      // `exp` by design; every other surface still needs one.
      const claims = await verifySurfaceCredential(header.slice('Bearer '.length).trim(), {
        userPublicKey: account.userPublicKey,
        expectAnyExp: true,
      });
      if (claims.exp === undefined && !isDeviceSurfaceKind(claims.surface_kind)) return false;
      return !deps.registry.isRevoked(claims.surface_id);
    } catch {
      return false;
    }
  };

  app.post('/api/timers', async (req, reply) => {
    if (!(await authed(req.headers.authorization))) {
      return reply.code(401).send({ error: 'unauthenticated' });
    }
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
