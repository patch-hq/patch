// Finished chats → the Manager: what is waiting, and deliver now (spec/06 § Finished chats,
// `patch threads finished` / `send-finished`).

import type { FastifyInstance } from 'fastify';
import type { Registry } from './registry.js';
import type { ManagerFinishedCollector } from './manager-finished.js';
import { authed } from './http/authed.js';

export interface ManagerFinishedRoutesDeps {
  registry: Registry;
  collector: ManagerFinishedCollector;
}

export function registerManagerFinishedRoutes(
  app: FastifyInstance,
  deps: ManagerFinishedRoutesDeps,
): void {
  // What happened, named: nothing waiting, a delivery already in flight, sent
  // N chats, or refused with the reason. `sent` stays for older CLIs.
  app.post(
    '/api/manager/finished/send-now',
    authed(deps.registry, async (req, reply) => {
      const result = await deps.collector.sendNow();
      return reply.code(200).send({ sent: result.outcome === 'sent', ...result });
    }),
  );

  // What is waiting and when the last delivery went (Settings → Manager, `patch threads finished`).
  app.get(
    '/api/manager/finished',
    authed(deps.registry, async (req, reply) => {
      return reply.code(200).send(await deps.collector.status());
    }),
  );
}
