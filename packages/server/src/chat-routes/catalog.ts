// What a host offers, asked of it over the link: its skills in a folder, its models and its backends. These are
// per host, so the caller names the host and a made-up answer is never given: a timeout is a 504.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { checkRegisteredHost, UNKNOWN_HOST_STATUS } from '../host-addressing.js';
import { authed } from '../http/authed.js';
import { respond, type HostCalls } from './host-call.js';
import type { ChatRoutesDeps } from './index.js';

const SKILLS_TIMEOUT_MS = 5_000;
const MODELS_TIMEOUT_MS = 10_000;

const HostQuery = z.object({ hostId: z.string().min(1) }).strict();
const SkillsQuery = z.object({ folder: z.string().min(1), hostId: z.string().min(1) }).strict();

export const requestModels = (calls: HostCalls, surfaceId: string, hostId: string) =>
  calls.call(surfaceId, 'patch.models.response', MODELS_TIMEOUT_MS, (requestId) => ({
    type: 'patch.models.request',
    requestId,
    hostId,
  }));

export function registerCatalogRoutes(
  app: FastifyInstance,
  deps: ChatRoutesDeps,
  calls: HostCalls,
): void {
  // The folder's `.claude/skills`, for the job editor's picker, the transcript's Skill link and `/` autocomplete.
  // `paths`, `descriptions` and `frontmatter` pass through only when the host named them: absent means "this host
  // cannot tell", which a surface must not read as "there are none".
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
      const result = await calls.call(
        auth.surfaceId,
        'patch.skills.response',
        SKILLS_TIMEOUT_MS,
        (requestId) => ({
          type: 'patch.skills.request',
          requestId,
          folder,
          hostId,
        }),
      );
      return respond(reply, result, { folder_not_found: 404 }, 'skills error', (r) =>
        reply.code(200).send({
          skills: r.skills ?? [],
          ...(r.paths ? { paths: r.paths } : {}),
          ...(r.descriptions ? { descriptions: r.descriptions } : {}),
          ...(r.frontmatter ? { frontmatter: r.frontmatter } : {}),
        }),
      );
    }),
  );

  app.get(
    '/api/models',
    authed(deps.registry, async (req, reply, auth) => {
      const q = HostQuery.safeParse(req.query);
      if (!q.success) {
        return reply.code(400).send({ error: 'invalid query', issues: q.error.issues });
      }
      const { hostId } = q.data;
      const unknownHost = checkRegisteredHost(deps.registry, hostId);
      if (unknownHost) return reply.code(UNKNOWN_HOST_STATUS).send(unknownHost);
      const result = await requestModels(calls, auth.surfaceId, hostId);
      if (result === 'timeout') return reply.code(504).send({ error: 'daemon_timeout' });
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
    authed(deps.registry, async (req, reply, auth) => {
      const q = HostQuery.safeParse(req.query);
      if (!q.success) {
        return reply.code(400).send({ error: 'invalid query', issues: q.error.issues });
      }
      const { hostId } = q.data;
      const unknownHost = checkRegisteredHost(deps.registry, hostId);
      if (unknownHost) return reply.code(UNKNOWN_HOST_STATUS).send(unknownHost);
      const result = await calls.call(
        auth.surfaceId,
        'patch.backends.response',
        MODELS_TIMEOUT_MS,
        (requestId) => ({
          type: 'patch.backends.request',
          requestId,
          hostId,
        }),
      );
      if (result === 'timeout') return reply.code(504).send({ error: 'daemon_timeout' });
      return reply.code(200).send({ backends: result.backends, accounts: result.accounts });
    }),
  );
}
