// What a host offers: its skills in a folder and its backends, asked of it over the link, and its models, which
// the server keeps (`model-catalogues.ts`). These are per host, so the caller names the host and a made-up answer
// is never given: a host that cannot answer and has nothing saved is a 504.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { checkRegisteredHost, UNKNOWN_HOST_STATUS } from '../host-addressing.js';
import { senderOf } from '../caller/caller.js';
import { authed, called } from '../http/authed.js';
import type { ChatRoutesDeps } from './index.js';

const SKILLS_TIMEOUT_MS = 5_000;
const MODELS_TIMEOUT_MS = 10_000;

const HostQuery = z.object({ hostId: z.string().min(1) }).strict();
const SkillsQuery = z.object({ folder: z.string().min(1), hostId: z.string().min(1) }).strict();

export function registerCatalogRoutes(app: FastifyInstance, deps: ChatRoutesDeps): void {
  const { hostAsks } = deps;
  // The folder's `.claude/skills`, for the job editor's picker, the transcript's Skill link and `/` autocomplete.
  app.get(
    '/api/skills',
    authed(deps.registry, async (req, reply, auth) => {
      const q = SkillsQuery.safeParse(req.query);
      if (!q.success) {
        return reply.code(400).send({ error: 'invalid query', issues: q.error.issues });
      }
      const { folder, hostId } = q.data;
      const unknownHost = checkRegisteredHost(deps.registry, hostId);
      if (unknownHost) return reply.code(UNKNOWN_HOST_STATUS).send(unknownHost);
      const out = hostAsks.unwrap(
        await hostAsks.ask({
          peerId: hostId,
          surfaceId: senderOf(auth),
          timeoutMs: SKILLS_TIMEOUT_MS,
          frame: (requestId) => ({ type: 'patch.skills.request', requestId, folder, hostId }),
        }),
        { what: 'skills error', statuses: { folder_not_found: 404 } },
      );
      if (!('answer' in out)) return reply.code(out.status).send(out.refusal);
      const { skills, paths, descriptions, frontmatter } = out.answer;
      if (!skills || !paths || !descriptions || !frontmatter)
        return reply
          .code(502)
          .send({ error: 'internal', message: 'the host\u2019s skills answer is incomplete' });
      return reply.code(200).send({ skills, paths, descriptions, frontmatter });
    }),
  );

  app.get(
    '/api/models',
    called(async (req, reply) => {
      const q = HostQuery.safeParse(req.query);
      if (!q.success) {
        return reply.code(400).send({ error: 'invalid query', issues: q.error.issues });
      }
      const { hostId } = q.data;
      const unknownHost = checkRegisteredHost(deps.registry, hostId);
      if (unknownHost) return reply.code(UNKNOWN_HOST_STATUS).send(unknownHost);
      const result = await deps.modelCatalogues.read(hostId);
      if (result === 'unanswered') return reply.code(504).send({ error: 'daemon_timeout' });
      // A host whose second credential expired still offers the first backend's models: both lists go back and the
      // picker shows the error against the failing backend. Only a host where nothing resolved is an error.
      if (result.models.length === 0 && result.errors.length > 0) {
        const first = result.errors[0]!;
        return reply
          .code(502)
          .send({ error: first.code, message: first.message, errors: result.errors });
      }
      return reply.code(200).send({
        hostId: result.hostId,
        models: result.models,
        errors: result.errors,
        ...(result.fetchedAt !== undefined ? { fetchedAt: result.fetchedAt } : {}),
      });
    }),
  );

  app.get(
    '/api/hosts/backends',
    called(async (req, reply, caller) => {
      const q = HostQuery.safeParse(req.query);
      if (!q.success) {
        return reply.code(400).send({ error: 'invalid query', issues: q.error.issues });
      }
      const { hostId } = q.data;
      const unknownHost = checkRegisteredHost(deps.registry, hostId);
      if (unknownHost) return reply.code(UNKNOWN_HOST_STATUS).send(unknownHost);
      const out = hostAsks.unwrap(
        await hostAsks.ask({
          peerId: hostId,
          surfaceId: senderOf(caller),
          timeoutMs: MODELS_TIMEOUT_MS,
          frame: (requestId) => ({ type: 'patch.backends.request', requestId, hostId }),
        }),
      );
      if (!('answer' in out)) return reply.code(out.status).send(out.refusal);
      return reply.code(200).send({ backends: out.answer.backends, accounts: out.answer.accounts });
    }),
  );
}
