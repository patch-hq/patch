// The document editor's routes (spec/14 § Document editor): one `.md` file's view, its mutations, and the Word and
// PDF conversions. Each is a round trip to the chat's host.

import type { FastifyInstance } from 'fastify';
import { authed } from '../http/authed.js';
import { respond, type HostCalls } from './host-call.js';
import { pathRefusal } from './paths.js';
import { knownChat } from './shared.js';
import type { ChatRoutesDeps } from './index.js';

const TIMEOUT_MS = 5_000;
/** A .docx import extracts every image and a PDF export launches a headless browser. */
const CONVERT_TIMEOUT_MS = 30_000;

const DOC_STATUS = {
  chat_not_found: 404,
  not_found: 404,
  path_escape: 400,
  conflict: 409,
  internal: 502,
  invalid: 400,
  browser_missing: 503,
};

export function registerDocRoutes(
  app: FastifyInstance,
  deps: ChatRoutesDeps,
  calls: HostCalls,
): void {
  app.get(
    '/api/chats/:id/doc',
    authed<{ Params: { id: string }; Querystring: { path?: string } }>(
      deps.registry,
      async (req, reply, auth) => {
        if (!(await knownChat(deps, reply, req.params.id))) return reply;
        const path = (req.query?.path ?? '').toString();
        const refusal = pathRefusal(path);
        if (refusal) return reply.code(400).send(refusal);
        const result = await calls.call(
          auth.surfaceId,
          'patch.doc.response',
          TIMEOUT_MS,
          (requestId) => ({
            type: 'patch.doc.request',
            requestId,
            chatId: req.params.id,
            path,
          }),
        );
        return respond(reply, result, DOC_STATUS, 'doc error', (r) => reply.code(200).send(r.view));
      },
    ),
  );

  // Every surface-facing mutation: mode switch, accept or reject, comment, reply, resolve, restore. The host's
  // `DocAction` schema is the real validation; this checks enough for a fast 400 instead of a 5s timeout.
  app.post(
    '/api/chats/:id/doc/action',
    authed<{
      Params: { id: string };
      Body: { path?: string; action?: { op?: string } & Record<string, unknown> };
    }>(deps.registry, async (req, reply, auth) => {
      if (!(await knownChat(deps, reply, req.params.id))) return reply;
      const { path, action } = req.body ?? {};
      const refusal = pathRefusal(path);
      if (refusal) return reply.code(400).send(refusal);
      if (!action || typeof action.op !== 'string') {
        return reply.code(400).send({ error: 'action_invalid', message: 'action.op is required' });
      }
      const result = await calls.call(
        auth.surfaceId,
        'patch.doc_action.response',
        TIMEOUT_MS,
        (requestId) =>
          ({
            type: 'patch.doc_action.request',
            requestId,
            chatId: req.params.id,
            path: path as string,
            action,
          }) as never,
      );
      return respond(reply, result, DOC_STATUS, 'doc action error', (r) =>
        reply.code(200).send(r.view),
      );
    }),
  );

  // Opening a `.docx` converts it to the `.md` the editor opens.
  app.post(
    '/api/chats/:id/doc/convert',
    authed<{ Params: { id: string }; Body: { path?: string } }>(
      deps.registry,
      async (req, reply, auth) => {
        if (!(await knownChat(deps, reply, req.params.id))) return reply;
        const path = req.body?.path;
        const refusal = pathRefusal(path);
        if (refusal) return reply.code(400).send(refusal);
        const result = await calls.call(
          auth.surfaceId,
          'patch.doc_convert.response',
          CONVERT_TIMEOUT_MS,
          (requestId) => ({
            type: 'patch.doc_convert.request',
            requestId,
            chatId: req.params.id,
            path: path as string,
          }),
        );
        return respond(reply, result, DOC_STATUS, 'doc convert error', (r) =>
          reply.code(200).send({
            mdPath: r.mdPath,
            warnings: r.warnings ?? [],
            reused: r.reused ?? false,
          }),
        );
      },
    ),
  );

  // The exported bytes come back base64 over the host link and are decoded here, so the surface gets a real
  // download in the same round trip that writes the file beside the `.md`.
  app.post(
    '/api/chats/:id/doc/export',
    authed<{ Params: { id: string }; Body: { path?: string; format?: string } }>(
      deps.registry,
      async (req, reply, auth) => {
        if (!(await knownChat(deps, reply, req.params.id))) return reply;
        const path = req.body?.path;
        const refusal = pathRefusal(path);
        if (refusal) return reply.code(400).send(refusal);
        const format = req.body?.format;
        if (format !== 'docx' && format !== 'pdf' && format !== 'md') {
          return reply
            .code(400)
            .send({ error: 'format_invalid', message: 'format must be docx, pdf or md' });
        }
        const result = await calls.call(
          auth.surfaceId,
          'patch.doc_export.response',
          CONVERT_TIMEOUT_MS,
          (requestId) => ({
            type: 'patch.doc_export.request',
            requestId,
            chatId: req.params.id,
            path: path as string,
            format,
          }),
        );
        return respond(reply, result, DOC_STATUS, 'doc export error', (r) =>
          reply
            .code(200)
            .header('Content-Type', r.mimeType ?? 'application/octet-stream')
            .header(
              'Content-Disposition',
              `attachment; filename="${(r.path ?? `export.${format}`).split('/').pop()}"`,
            )
            .header('X-Patch-Doc-Path', r.path ?? '')
            .header('X-Patch-Doc-Warnings', JSON.stringify(r.warnings ?? []))
            .send(Buffer.from(r.dataBase64 ?? '', 'base64')),
        );
      },
    ),
  );
}
