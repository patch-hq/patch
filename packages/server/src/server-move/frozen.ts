// A server that is frozen for a move (spec/11 § Moving the server): nothing
// runs but what the move needs. No registry writes, jobs, chats or sockets: the
// data folder cannot change under the copy. It keeps the relay channel and
// answers the move's routes until the target has the data or the move ends.

import type { SealedStore } from '../sealed-store.js';
import type { FastifyInstance } from 'fastify';
import { createServer } from '../http/create-server.js';
import { Registry } from '../registry.js';
import { GIT_SHA, VERSION } from '../version.js';
import { processLoopLag } from '@patch/wire/loop-lag';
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
  app.get('/api/healthz', { logLevel: 'warn' }, async () => ({
    ok: true as const,
    version: VERSION,
    gitSha: GIT_SHA,
    loopLag: processLoopLag.summary(),
  }));
  registerMoveRoutes(app, {
    registry: Registry.load(opts.dataDir, opts.secrets),
    moves: opts.moves,
  });
  return app;
}
