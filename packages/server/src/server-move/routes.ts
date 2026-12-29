// The move's HTTP surface (spec/03 § Moving the server). A person's surface asks,
// starts, cancels and confirms; the target host freezes the server, pulls the
// data and commits. A running server and a frozen one register the same routes:
// what each can answer is what its service says.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  SERVER_MOVE_CHUNK_BYTES,
  SERVER_MOVE_MANIFEST_PAGE,
  ServerMoveProgressReport,
  ServerMoveStartRequest,
} from '@patch/wire';
import { z } from 'zod';
import { hostProves } from '../caller/device-proof.js';
import { authed, hostAuthed } from '../http/authed.js';
import type { Registry } from '../registry.js';
import { MoveRefused, type MoveService } from './service.js';

const UNPROVED =
  'This host has not shown that it holds the key it was added with. Update Patch on it, or add it again.';

const MoveId = z.object({ moveId: z.string().min(1) }).strict();
const Commit = z.object({ moveId: z.string().min(1), rootHash: z.string().length(64) }).strict();
/** Shown on the Move screen: no more of the target's own words than a person would read. */
const Reason = z
  .string()
  .min(1)
  .transform((said) => said.slice(0, 500));
const Abort = z.object({ moveId: z.string().min(1), reason: Reason }).strict();
const Page = z.object({
  moveId: z.string().min(1),
  after: z.coerce.number().int().min(0),
  limit: z.coerce.number().int().min(1).max(SERVER_MOVE_MANIFEST_PAGE),
});
const Chunk = z.object({
  moveId: z.string().min(1),
  path: z.string().min(1),
  offset: z.coerce.number().int().min(0),
  length: z.coerce.number().int().min(1).max(SERVER_MOVE_CHUNK_BYTES),
});

export function registerMoveRoutes(
  app: FastifyInstance,
  deps: { registry: Registry; moves: MoveService },
): void {
  const { registry, moves } = deps;

  /** A refusal is an answer with its reason; anything else is a bug and stays one. */
  const answering =
    <T>(reply: FastifyReply, run: () => T | Promise<T>) =>
    async (): Promise<unknown> => {
      try {
        return await run();
      } catch (err) {
        if (err instanceof MoveRefused) {
          return reply
            .code(err.status)
            .send({ error: err.code, message: err.message, ...err.extra });
        }
        throw err;
      }
    };
  /** What stops the server, hands over its data and keys, or gives the move up: the target signs each call. */
  const fromTarget = (
    handler: (req: FastifyRequest, reply: FastifyReply, hostId: string) => unknown,
  ) =>
    hostAuthed(registry, async (req, reply, hostId) =>
      hostProves(registry, hostId, req)
        ? handler(req, reply, hostId)
        : reply.code(403).send({ error: 'needs_host_proof', message: UNPROVED }),
    );
  const bad = (reply: FastifyReply, error: z.ZodError): FastifyReply =>
    reply.code(400).send({ error: 'bad_request', message: error.issues[0]?.message });

  app.get(
    '/api/server-move/preflight',
    authed(registry, async (_req, reply) => answering(reply, () => moves.preflight())()),
  );
  app.get(
    '/api/server-move',
    authed(registry, async () => ({ move: moves.record() })),
  );
  app.post(
    '/api/server-move',
    authed(registry, async (req, reply) => {
      const body = ServerMoveStartRequest.safeParse(req.body);
      if (!body.success) return bad(reply, body.error);
      return answering(reply, async () => ({ move: await moves.start(body.data) }))();
    }),
  );
  app.post(
    '/api/server-move/cancel',
    authed(registry, async (_req, reply) =>
      answering(reply, () => ({ move: moves.end('cancelled', 'Cancelled.') }))(),
    ),
  );
  app.post(
    '/api/server-move/confirm',
    authed(registry, async (_req, reply) =>
      answering(reply, () => {
        moves.confirm();
        return { ok: true };
      })(),
    ),
  );

  app.post(
    '/api/server-move/freeze',
    fromTarget(async (req, reply, hostId) => {
      const body = MoveId.safeParse(req.body);
      if (!body.success) return bad(reply, body.error);
      return answering(reply, () => {
        const frozen = moves.freeze(body.data.moveId, hostId);
        return frozen ? reply.code(200).send(frozen) : reply.code(202).send({ state: 'freezing' });
      })();
    }),
  );
  app.get(
    '/api/server-move/manifest',
    fromTarget(async (req, reply, hostId) => {
      const q = Page.safeParse(req.query);
      if (!q.success) return bad(reply, q.error);
      return answering(reply, () =>
        moves.manifestPage(q.data.moveId, hostId, q.data.after, q.data.limit),
      )();
    }),
  );
  app.get(
    '/api/server-move/keys',
    fromTarget(async (req, reply, hostId) => {
      const q = MoveId.safeParse(req.query);
      if (!q.success) return bad(reply, q.error);
      return answering(reply, () => moves.keys(q.data.moveId, hostId))();
    }),
  );
  app.get(
    '/api/server-move/file',
    fromTarget(async (req, reply, hostId) => {
      const q = Chunk.safeParse(req.query);
      if (!q.success) return bad(reply, q.error);
      return answering(reply, async () =>
        reply
          .header('content-type', 'application/octet-stream')
          .send(
            await moves.chunk(q.data.moveId, hostId, q.data.path, q.data.offset, q.data.length),
          ),
      )();
    }),
  );
  app.post(
    '/api/server-move/progress',
    fromTarget(async (req, reply, hostId) => {
      const body = ServerMoveProgressReport.safeParse(req.body);
      if (!body.success) return bad(reply, body.error);
      return answering(reply, () => {
        moves.progress(hostId, body.data);
        return { ok: true };
      })();
    }),
  );
  app.post(
    '/api/server-move/commit',
    fromTarget(async (req, reply, hostId) => {
      const body = Commit.safeParse(req.body);
      if (!body.success) return bad(reply, body.error);
      return answering(reply, () => moves.commit(body.data.moveId, hostId, body.data.rootHash))();
    }),
  );
  app.post(
    '/api/server-move/release',
    fromTarget(async (req, reply, hostId) => {
      const body = MoveId.safeParse(req.body);
      if (!body.success) return bad(reply, body.error);
      return answering(reply, () => {
        const { stop } = moves.release(body.data.moveId, hostId);
        reply.raw.once('finish', stop);
        return { ok: true };
      })();
    }),
  );
  app.post(
    '/api/server-move/abort',
    fromTarget(async (req, reply, hostId) => {
      const body = Abort.safeParse(req.body);
      if (!body.success) return bad(reply, body.error);
      return answering(reply, () => ({
        move: moves.abort(body.data.moveId, hostId, body.data.reason),
      }))();
    }),
  );
}
