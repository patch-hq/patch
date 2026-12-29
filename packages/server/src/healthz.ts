import type { FastifyInstance } from 'fastify';
import { localServerProof } from '@patch/auth';
import type { HealthzResponse } from '@patch/wire';
import { processLoopLag } from '@patch/wire/loop-lag';
import { GIT_SHA, VERSION } from './version.js';

/** The public probe. Asked with a `challenge`, a server that has a local-admin secret proves that it holds it. */
export function registerHealthz(app: FastifyInstance, localAdmin?: () => string | undefined): void {
  app.get<{ Querystring: { challenge?: unknown } }>(
    '/api/healthz',
    // At probe frequency the per-request log line would overwhelm structured-log search.
    { logLevel: 'warn' },
    async ({ query: { challenge } }): Promise<HealthzResponse> => {
      const secret = typeof challenge === 'string' ? localAdmin?.() : undefined;
      return {
        ok: true,
        version: VERSION,
        gitSha: GIT_SHA,
        loopLag: processLoopLag.summary(),
        ...(secret ? { proof: localServerProof(secret, String(challenge)) } : {}),
      };
    },
  );
}
