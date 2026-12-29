// A server that is frozen for a move (spec/11 § Moving the server): nothing
// runs but what the move needs. No registry writes, jobs, chats or sockets: the
// data folder cannot change under the copy. It keeps the relay channel and
// answers the move's routes until the target has the data or the move ends.

import type { SealedStore } from '../sealed-store.js';
import type { FastifyInstance } from 'fastify';
import { registerCallerAuthority } from '../caller/authority.js';
import { registerHealthz } from '../healthz.js';
import { createServer } from '../http/create-server.js';
import { Registry } from '../registry.js';
import { LOCAL_ADMIN_TOKEN } from '../server-secrets.js';
import { registerMoveRoutes } from './routes.js';
import type { MoveService } from './service.js';

/**
 * The folder is hashed before anything listens, so the answer to the target's
 * first request already has the numbers in it; the registry is read after, so
 * the hash is of the folder as it was frozen.
 */
export async function buildFrozen(opts: {
  dataDir: string;
  moves: MoveService;
  secrets: SealedStore;
  logger?: boolean | object;
}): Promise<FastifyInstance> {
  await opts.moves.begin();
  const { app } = await createServer({
    ...(opts.logger !== undefined ? { logger: opts.logger } : {}),
  });
  const registry = Registry.load(opts.dataDir, opts.secrets).freeze();
  registerCallerAuthority(app, registry);
  registerHealthz(app, () => opts.secrets.get(LOCAL_ADMIN_TOKEN));
  registerMoveRoutes(app, { registry, moves: opts.moves });
  return app;
}
