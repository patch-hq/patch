import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Daemon } from '../chatRunner.js';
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

export function registerDiag(app: FastifyInstance, _kit: RouteKit, deps: DiagDeps): void {
  const { daemon, serverLink } = deps;
  // --- Link/offline diagnostics (spec/12 ## Observability) ------------------
  // These back `patch doctor` and the offline/reconnect e2e checks against the
  // RUNNING host. They report/act on the real ServerLink.

  // GET /internal/diag/link — host→server link status + offline-buffer size.
  app.get('/internal/diag/link', async () => serverLink.diagnostics());

  // POST /internal/diag/drop-link — sever the upstream socket while the host
  // stays alive (spec/12 "Host → server disconnect"). Outbound events buffer;
  // backoff reconnect fires. Returns { dropped: boolean }.
  app.post('/internal/diag/drop-link', async () => ({
    dropped: serverLink.dropLink(),
  }));

  // POST /internal/diag/flood-buffer — push N synthetic outbound events for a
  // single chat into the offline buffer (spec/12 "max 10k events per chat; drop
  // oldest with a warning"). Drives the bounded-buffer cap/drop/warn on the
  // RUNNING host, where an organic event flood is infeasible (the cross-chat
  // send-to path is rate-limited to 60/min). Sever the link first
  // (/internal/diag/drop-link) so events buffer rather than going to the wire,
  // then flood, then read /internal/diag/link to observe the cap. Returns
  // { bufferSize } — the real post-push buffer occupancy, which the cap clamps.
  const FloodBufferBody = z
    .object({
      chatId: z.string().min(1),
      count: z.number().int().positive().max(1_000_000),
    })
    .strict();
  app.post('/internal/diag/flood-buffer', async (req) => {
    const { chatId, count } = parse(FloodBufferBody, req.body);
    return { bufferSize: serverLink.floodBuffer(chatId, count) };
  });

  // GET /internal/diag/resume/:id — the resume argument handed to the SDK on
  // the chat's most-recent query (spec/02 ## Host restart behaviour). Lets
  // the restart-resume guarantee (D3-6) be OBSERVED on the running app.
  app.get<{ Params: { id: string } }>('/internal/diag/resume/:id', async (req) => {
    const diag = daemon.lastQuery.get(req.params.id);
    if (!diag) throw refuse(404, 'no_query_run', 'no query has run for this chat');
    return { resumeSessionId: diag.resumeSessionId ?? null, at: diag.at };
  });
}
