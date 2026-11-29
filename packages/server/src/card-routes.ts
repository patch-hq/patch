// Glance cards REST (spec/16 § Glance cards): the apps dismiss a card the same
// way a screen does, and it goes everywhere. Auth is the surface credential.

import type { FastifyInstance } from 'fastify';
import { requireAuth } from './folder-routes.js';
import type { Registry } from './registry.js';
import type { ScreenService } from './screens.js';

export function registerCardRoutes(
  app: FastifyInstance,
  deps: { registry: Registry; screens: ScreenService },
): void {
  app.delete<{ Params: { id: string } }>('/api/cards/:id', async (req, reply) => {
    try {
      await requireAuth(req, deps.registry);
    } catch {
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    if (!deps.screens.dismissCard(req.params.id)) {
      return reply.code(404).send({ error: `no card ${req.params.id}` });
    }
    return reply.code(200).send({ ok: true });
  });
}
