// The file browser's routes. Each is a round trip to the chat's host over the link; a timeout is a 504 and every
// refusal keeps its own status, so a destructive operation never reads as done when it was not.

import type { FastifyInstance } from 'fastify';
import { authed } from '../http/authed.js';
import { respond, type HostCalls } from './host-call.js';
import { pathRefusal } from './paths.js';
import { knownChat } from './shared.js';
import type { ChatRoutesDeps } from './index.js';

const TIMEOUT_MS = 5_000;

const FILE_STATUS = {
  chat_not_found: 404,
  not_found: 404,
  path_escape: 400,
  not_a_file: 400,
  no_head_baseline: 409,
  internal: 502,
};

const FILE_OP_STATUS = {
  chat_not_found: 404,
  not_found: 404,
  path_escape: 400,
  missing_target: 400,
  exists: 409,
  not_empty: 409,
  internal: 502,
};

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  pdf: 'application/pdf',
};

const mimeTypeFor = (path: string): string =>
  MIME_BY_EXT[path.slice(path.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream';

const flag = (v: string | undefined): boolean => v === '1' || v === 'true';
const FILE_OPS = ['create', 'create_dir', 'delete', 'rename'] as const;

export function registerFileRoutes(
  app: FastifyInstance,
  deps: ChatRoutesDeps,
  calls: HostCalls,
): void {
  app.get(
    '/api/chats/:id/files',
    authed<{
      Params: { id: string };
      Querystring: {
        path?: string;
        content?: string;
        recursive?: string;
        maxEntries?: string;
        ref?: string;
      };
    }>(deps.registry, async (req, reply, auth) => {
      if (!(await knownChat(deps, reply, req.params.id))) return reply;
      const path = (req.query?.path ?? '').toString();
      const refusal = pathRefusal(path, { allowEmpty: true });
      if (refusal) return reply.code(400).send(refusal);
      // A malformed maxEntries would reach the host as a frame it drops, and the caller would wait out the
      // timeout for a misleading 504.
      let maxEntries: number | undefined;
      if (req.query?.maxEntries !== undefined && req.query.maxEntries !== '') {
        maxEntries = Number(req.query.maxEntries);
        if (!Number.isInteger(maxEntries) || maxEntries <= 0) {
          return reply.code(400).send({
            error: 'maxEntries_invalid',
            message: 'maxEntries must be a positive integer',
          });
        }
      }
      const content = flag(req.query?.content);
      const result = await calls.call(
        auth.surfaceId,
        'patch.files.response',
        TIMEOUT_MS,
        (requestId) => ({
          type: 'patch.files.request',
          requestId,
          chatId: req.params.id,
          path,
          ...(content ? { content: true } : {}),
          ...(flag(req.query?.recursive) ? { recursive: true } : {}),
          ...(maxEntries !== undefined ? { maxEntries } : {}),
          ...(req.query?.ref === 'head' ? { ref: 'head' as const } : {}),
        }),
      );
      return respond(reply, result, FILE_STATUS, 'files error', (r) =>
        reply
          .code(200)
          .send(
            content
              ? { path: r.path ?? '', content: r.content ?? '', size: r.size ?? 0 }
              : { path: r.path ?? '', entries: r.entries ?? [] },
          ),
      );
    }),
  );

  // The bytes under the file's real Content-Type, for the preview of an image or PDF. Behind the same bearer auth
  // as the rest, so the web client fetches it with the header and points the element at a Blob URL.
  app.get(
    '/api/chats/:id/files/raw',
    authed<{ Params: { id: string }; Querystring: { path?: string } }>(
      deps.registry,
      async (req, reply, auth) => {
        if (!(await knownChat(deps, reply, req.params.id))) return reply;
        const path = (req.query?.path ?? '').toString();
        const refusal = pathRefusal(path);
        if (refusal) return reply.code(400).send(refusal);
        const result = await calls.call(
          auth.surfaceId,
          'patch.files.response',
          TIMEOUT_MS,
          (requestId) => ({
            type: 'patch.files.request',
            requestId,
            chatId: req.params.id,
            path,
            content: true,
            encoding: 'base64',
          }),
        );
        return respond(reply, result, FILE_STATUS, 'files error', (r) =>
          reply
            .code(200)
            .type(mimeTypeFor(path))
            .send(Buffer.from(r.content ?? '', 'base64')),
        );
      },
    ),
  );

  // Create, rename and delete (spec/14 § File browser).
  app.post(
    '/api/chats/:id/files',
    authed<{ Params: { id: string }; Body: { op?: string; path?: string; to?: string } }>(
      deps.registry,
      async (req, reply, auth) => {
        if (!(await knownChat(deps, reply, req.params.id))) return reply;
        const body = req.body ?? {};
        const op = FILE_OPS.find((o) => o === body.op);
        if (op === undefined) {
          return reply
            .code(400)
            .send({ error: 'op_invalid', message: `op must be one of ${FILE_OPS.join(', ')}` });
        }
        const refusal = pathRefusal(body.path) ?? (op === 'rename' ? pathRefusal(body.to) : null);
        if (refusal) return reply.code(400).send(refusal);
        const result = await calls.call(
          auth.surfaceId,
          'patch.file_op.response',
          TIMEOUT_MS,
          (requestId) => ({
            type: 'patch.file_op.request',
            requestId,
            chatId: req.params.id,
            op,
            path: body.path as string,
            ...(op === 'rename' ? { to: body.to as string } : {}),
          }),
        );
        return respond(reply, result, FILE_OP_STATUS, 'file operation failed', (r) =>
          reply.code(200).send({ path: r.path ?? '' }),
        );
      },
    ),
  );
}
