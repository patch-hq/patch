import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Daemon } from '../chatRunner.js';
import { hostOnly, reaching } from './caller.js';
import { parse, refuse } from './errors.js';
import type { RouteKit } from './kit.js';

export interface DiagDeps {
  daemon: Daemon;
  /** Live host→server link diagnostics and the spec/12 link-drop control. */
  serverLink: {
    diagnostics: () => { online: boolean; bufferSize: number; bufferMaxPerChat: number };
    dropLink: () => boolean;
    /** Push `count` synthetic outbound events for `chatId` into the offline buffer; returns the post-push total. */
    floodBuffer: (chatId: string, count: number) => number;
  };
}

const FloodBufferBody = z
  .object({
    chatId: z.string().min(1),
    count: z.number().int().positive().max(1_000_000),
  })
  .strict();

/** Back `patch doctor` and the offline/reconnect e2e checks against the running host (spec/12 ## Observability). */
export function registerDiag(app: FastifyInstance, _kit: RouteKit, deps: DiagDeps): void {
  const { daemon, serverLink } = deps;

  app.get('/internal/diag/link', async (req) => {
    hostOnly(req);
    return serverLink.diagnostics();
  });

  // Severs the upstream socket while the host stays alive; outbound events buffer and backoff reconnect fires.
  app.post('/internal/diag/drop-link', async (req) => {
    hostOnly(req);
    return { dropped: serverLink.dropLink() };
  });

  // Drives the bounded-buffer cap on the running host, where an organic flood is infeasible (cross-chat
  // send-to is rate-limited). Drop the link first so events buffer, then read /link to see the cap.
  // A large count holds up every chat on the host while it runs.
  app.post('/internal/diag/flood-buffer', async (req) => {
    hostOnly(req);
    const { chatId, count } = parse(FloodBufferBody, req.body);
    return { bufferSize: serverLink.floodBuffer(chatId, count) };
  });

  // The resume argument handed to the SDK on the chat's latest query, so restart-resume can be observed.
  app.get<{ Params: { id: string } }>('/internal/diag/resume/:id', async (req) => {
    const diag = daemon.lastQuery.get(reaching(req, req.params.id, daemon));
    if (!diag) throw refuse(404, 'no_query_run', 'no query has run for this chat');
    return { resumeSessionId: diag.resumeSessionId ?? null, at: diag.at };
  });
}
