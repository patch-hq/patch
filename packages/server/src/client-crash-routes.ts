// Client crash reports.
//
// POST /api/client-crashes — a surface (the phone) reports a JS error caught by
// its chat-screen error boundary / global handler, or a native crash it found
// on the next launch. GET /api/client-crashes — read the stored reports back.
//
// Reports are appended to `<dataDir>/client-crashes.jsonl` and logged at error
// level, so they are readable from both the file and the server log. A crash
// that happened on a phone otherwise leaves no text anywhere the developer can
// reach.
//
// NO FALLBACK: a malformed report is a 400, an unwritable store is a 500.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { z } from 'zod';
import { CLIENT_CRASH_LIMITS as LIMIT } from '@patch/wire';
import { isPerson, senderOf } from './caller/caller.js';
import { authed } from './http/authed.js';
import type { Registry } from './registry.js';
import type { IssueFiler } from './issue-filer.js';

const ClientCrashBody = z
  .object({
    /** Where it was caught: error boundary, global JS handler, native, or the stall watchdog. */
    source: z.enum(['boundary', 'global', 'native', 'stall']),
    message: z.string().max(LIMIT.message),
    stack: z.string().max(LIMIT.stack).optional(),
    componentStack: z.string().max(LIMIT.componentStack).optional(),
    chatId: z.string().max(LIMIT.chatId).optional(),
    route: z.string().max(LIMIT.route).optional(),
    fatal: z.boolean().optional(),
    build: z.string().max(LIMIT.build).optional(),
    /** Epoch ms the crash happened on the device. */
    occurredAt: z.number().int().nonnegative(),
  })
  .strict();

export type ClientCrashReport = z.infer<typeof ClientCrashBody>;

export interface StoredClientCrash extends ClientCrashReport {
  receivedAt: number;
  surfaceId: string;
}

export interface ClientCrashRoutesDeps {
  logger: Logger;
  registry: Registry;
  /** Where `client-crashes.jsonl` lives. */
  dataDir: string;
  /** Files a person's app's report as a GitHub issue while "Share bug reports" is on. */
  issueFiler?: IssueFiler;
}

export function registerClientCrashRoutes(app: FastifyInstance, deps: ClientCrashRoutesDeps): void {
  const file = join(deps.dataDir, 'client-crashes.jsonl');

  app.post(
    '/api/client-crashes',
    authed(deps.registry, async (req, reply, caller) => {
      const parsed = ClientCrashBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid crash report', issues: parsed.error.issues });
      }
      const stored: StoredClientCrash = {
        ...parsed.data,
        receivedAt: Date.now(),
        surfaceId: senderOf(caller),
      };
      mkdirSync(dirname(file), { recursive: true });
      appendFileSync(file, `${JSON.stringify(stored)}\n`);
      deps.logger.error({ clientCrash: stored }, 'client crash reported');
      // An agent acts on an issue's words, so only a person's app writes one. A stall is a
      // diagnostic for the host log, not a bug report to file.
      if (stored.source !== 'stall' && isPerson(caller))
        deps.issueFiler?.reportAuto({
          kind: 'client-crash',
          message: stored.message,
          stack: stored.stack,
          surface: 'mobile',
          route: stored.route,
          build: stored.build,
        });
      return { ok: true };
    }),
  );

  app.get('/api/client-crashes', async () => {
    if (!existsSync(file)) return { crashes: [] as StoredClientCrash[] };
    const crashes = readFileSync(file, 'utf8')
      .split('\n')
      .filter((l) => l.length > 0)
      .flatMap((l) => {
        try {
          return [JSON.parse(l) as StoredClientCrash];
        } catch (err) {
          // A crash mid-append leaves a truncated line; skip it, loudly.
          deps.logger.error(
            { err, line: l.slice(0, 200) },
            'client-crashes.jsonl: unreadable line skipped',
          );
          return [];
        }
      });
    return { crashes };
  });
}
