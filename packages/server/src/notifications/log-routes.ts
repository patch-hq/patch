// What the user has been told, and what is being asked of them (spec/09 § bell, § Waiting on you).

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Registry } from '../registry.js';
import type { NotificationLog } from './log.js';
import type { NeedsYouNotifier } from './needs-you.js';
import { authed } from '../http/authed.js';

const ReadBody = z.union([
  z.object({ ids: z.array(z.string().min(1)).min(1) }).strict(),
  z.object({ all: z.literal(true) }).strict(),
]);

export function registerNotificationLogRoutes(
  app: FastifyInstance,
  deps: {
    registry: Registry;
    log: NotificationLog;
    needsYou: Pick<NeedsYouNotifier, 'waitingAsks'>;
  },
): void {
  app.get(
    '/api/notifications',
    authed(deps.registry, async (req, reply) => {
      return reply.code(200).send(deps.log.snapshot());
    }),
  );

  app.get(
    '/api/chats/asks',
    authed(deps.registry, async (_req, reply) => {
      return reply.code(200).send({ asks: await deps.needsYou.waitingAsks() });
    }),
  );

  app.post(
    '/api/notifications/read',
    authed(deps.registry, async (req, reply) => {
      const parsed = ReadBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      deps.log.markRead(parsed.data);
      return reply.code(200).send(deps.log.snapshot());
    }),
  );
}
