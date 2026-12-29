import type { FastifyInstance } from 'fastify';
import type { HealthzResponse } from '@patch/wire';
import { processLoopLag } from '@patch/wire/loop-lag';
import { GIT_SHA, VERSION } from './version.js';

/** The public probe. */
export function registerHealthz(app: FastifyInstance): void {
  app.get(
    '/api/healthz',
    // At probe frequency the per-request log line would overwhelm structured-log search.
    { logLevel: 'warn' },
    async (): Promise<HealthzResponse> => ({
      ok: true,
      version: VERSION,
      gitSha: GIT_SHA,
      loopLag: processLoopLag.summary(),
    }),
  );
}
