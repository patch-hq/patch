// Host files REST (spec/03 § Files): the one file service, on a named HOST, by
// absolute path, with no chat in between.
//
//   GET  /api/hosts/:hostId/files?path=<abs>          list (no path = home)
//   GET  /api/hosts/:hostId/files/content?path=<abs>  read
//   PUT  /api/hosts/:hostId/files/content             write {path, content, baseVersion}
//   POST /api/hosts/:hostId/files/create|mkdir|delete {path}
//   POST /api/hosts/:hostId/files/rename              {path, to}
//   GET  /api/hosts/:hostId/files/raw?path=<abs>      the bytes of an image or PDF
//   GET  /api/hosts/:hostId/files/head|status?path=<abs>
//   GET  /api/hosts/:hostId/files/places|recent
//   GET  /api/hosts/:hostId/log?lines=N               the host's daemon log, last N lines
//
// Open to a person and to any host of the account, for any host of the
// account (spec/10 § Callers), and to an agent once `agentsControlChats` is on
// (the log excepted, which `patch_host_log` gives every agent); the hostId must
// name a host this account registered. Each call round-trips
// one `patch.host_files.request` to that host. NO FALLBACK: an offline host
// is refused up front (503) rather than left to time out, a timeout is a 504,
// and every host refusal keeps its own status — a save can never read as
// having landed when it did not.

import type { RefuseAway } from './host-away-refusal.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import type { WireEvent } from '@patch/wire';
import type { Registry } from './registry.js';
import type { HostLink } from './host-link.js';
import { checkRegisteredHost, UNKNOWN_HOST_STATUS } from './host-addressing.js';
import { senderOf, type Caller, type PublicCaller } from './caller/caller.js';
import { called } from './http/authed.js';
import { mayReachAccount } from './chat-routes/shared.js';
import type { ReachGate } from './reach-gate.js';
import { serveContent } from './http/content.js';
import { HOST_LOG_DEFAULT_LINES, readHostLog } from './host-log.js';

export interface HostFilesRoutesDeps {
  refuseAway: RefuseAway;
  logger: Logger;
  registry: Registry;
  hostLink: HostLink;
  idGenerator: () => string;
  /** Whether an agent may reach files at all: they belong to a computer, not to its chat. */
  gate: Pick<ReachGate, 'switchOn'>;
}

/** Long enough for a megabyte each way over a slow link; still bounded. */
export const HOST_FILES_TIMEOUT_MS = 10_000;

/** A raw read moves up to 25 MiB (base64) over the host link. */
export const HOST_FILES_RAW_TIMEOUT_MS = 60_000;

/** The types `raw` serves: previews only, never an executable or page the browser would run. */
export const RAW_CONTENT_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
};

/** A save's request body: up to 8 MiB of content, which JSON escaping can grow. */
export const HOST_FILES_BODY_LIMIT = 16 * 1024 * 1024;

type Response = Extract<WireEvent, { type: 'patch.host_files.response' }>;
type RequestBody = Omit<
  Extract<WireEvent, { type: 'patch.host_files.request' }>,
  'type' | 'requestId' | 'hostId'
>;
type ErrorCode = NonNullable<Response['error']>['code'];

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  path_invalid: 400,
  not_found: 404,
  not_a_directory: 400,
  not_a_file: 400,
  too_large: 413,
  binary: 415,
  conflict: 409,
  exists: 409,
  not_empty: 409,
  permission_denied: 403,
  internal: 502,
};

/** One host files round trip, for server code that needs a host's answer itself. */
export interface HostFilesClient {
  request(
    hostId: string,
    surfaceId: string,
    body: RequestBody,
    timeoutMs?: number,
  ): Promise<Response | 'timeout'>;
}

export function registerHostFilesRoutes(
  app: FastifyInstance,
  deps: HostFilesRoutesDeps,
): HostFilesClient {
  const pending = new Map<
    string,
    { resolve: (ev: Response) => void; timeout: NodeJS.Timeout; hostId: string }
  >();
  deps.hostLink.onEvent((event: WireEvent, from) => {
    if (event.type !== 'patch.host_files.response') return;
    const w = pending.get(event.requestId);
    if (!w) return;
    // Only the host that was asked may answer — a reply naming another host
    // is a routing bug, not an answer.
    if (event.hostId !== w.hostId || (from !== null && from !== w.hostId)) {
      deps.logger.warn(
        { requestId: event.requestId, asked: w.hostId, answered: event.hostId, from },
        'host files: response from a host that was not asked; ignoring',
      );
      return;
    }
    pending.delete(event.requestId);
    clearTimeout(w.timeout);
    w.resolve(event);
  });

  function request(
    hostId: string,
    surfaceId: string,
    body: RequestBody,
    timeoutMs = HOST_FILES_TIMEOUT_MS,
  ): Promise<Response | 'timeout'> {
    const requestId = deps.idGenerator();
    return new Promise<Response | 'timeout'>((resolve) => {
      const timeout = setTimeout(() => {
        pending.delete(requestId);
        resolve('timeout');
      }, timeoutMs);
      pending.set(requestId, { resolve, timeout, hostId });
      deps.hostLink.sendTo(hostId, surfaceId, {
        type: 'patch.host_files.request',
        requestId,
        hostId,
        ...body,
      });
    });
  }

  /**
   * The shared front half of every route: authenticate, check the host, build
   * the request (a string back from `build` is a 400 with that message), and
   * round-trip it. Returns the host's response, or null when a reply has
   * already been sent. Auth comes first, so an unauthenticated caller learns
   * nothing about what a valid body looks like.
   */
  async function roundTrip(
    req: FastifyRequest<{ Params: { hostId: string } }>,
    reply: FastifyReply,
    caller: Exclude<Caller, PublicCaller>,
    build: () => RequestBody | string,
    timeoutMs?: number,
  ): Promise<Response | null> {
    if (!mayReachAccount(deps.gate, req, reply, caller)) return null;
    const hostId = req.params.hostId;
    const unknownHost = checkRegisteredHost(deps.registry, hostId);
    if (unknownHost) {
      deps.logger.warn({ hostId }, 'host files rejected: unregistered hostId');
      await reply.code(UNKNOWN_HOST_STATUS).send(unknownHost);
      return null;
    }
    if (!deps.hostLink.isOnline(hostId)) {
      await reply.code(503).send(deps.refuseAway(hostId));
      return null;
    }
    const body = build();
    if (typeof body === 'string') {
      await reply.code(400).send({ error: 'path_invalid', message: body });
      return null;
    }
    const result = await request(hostId, senderOf(caller), body, timeoutMs);
    if (result === 'timeout') {
      await reply.code(504).send({ error: 'daemon_timeout' });
      return null;
    }
    if (!result.ok) {
      const code = result.error?.code ?? 'internal';
      await reply
        .code(STATUS_BY_CODE[code])
        .send({ error: code, message: result.error?.message ?? 'host files error' });
      return null;
    }
    return result;
  }

  type Query = { Params: { hostId: string }; Querystring: { path?: string } };
  type Post = { Params: { hostId: string }; Body: { path?: unknown; to?: unknown } };

  /** The host's answer without its envelope: what a route sends back. */
  const payload = ({ type: _t, requestId: _r, hostId: _h, ok: _o, ...rest }: Response) => rest;

  function pathRoute(op: 'list' | 'read' | 'head' | 'status', url: string, optional = false): void {
    app.get(
      url,
      called<Query>(async (req, reply, caller) => {
        const path = (req.query?.path ?? '').toString();
        const res = await roundTrip(req, reply, caller, () =>
          path || optional ? { op, ...(path ? { path } : {}) } : 'path is required',
        );
        return res ? reply.code(200).send(payload(res)) : reply;
      }),
    );
  }
  pathRoute('list', '/api/hosts/:hostId/files', true);
  pathRoute('read', '/api/hosts/:hostId/files/content');
  pathRoute('head', '/api/hosts/:hostId/files/head');
  pathRoute('status', '/api/hosts/:hostId/files/status');

  app.get(
    '/api/hosts/:hostId/files/raw',
    called<Query>(async (req, reply, caller) => {
      const path = (req.query?.path ?? '').toString();
      const type = RAW_CONTENT_TYPES[path.slice(path.lastIndexOf('.') + 1).toLowerCase()];
      const res = await roundTrip(
        req,
        reply,
        caller,
        () => (path ? { op: 'raw', path } : 'path is required'),
        HOST_FILES_RAW_TIMEOUT_MS,
      );
      if (!res) return reply;
      if (type === undefined || res.dataBase64 === undefined) {
        return reply.code(415).send({ error: 'binary', message: `${path} is not an image or PDF` });
      }
      return serveContent(reply.header('etag', `"${res.version}"`), {
        body: Buffer.from(res.dataBase64, 'base64'),
        type,
        cacheControl: 'private, no-cache',
      });
    }),
  );

  for (const op of ['places', 'recent'] as const) {
    app.get(
      `/api/hosts/:hostId/files/${op}`,
      called<{ Params: { hostId: string } }>(async (req, reply, caller) => {
        const res = await roundTrip(req, reply, caller, () => ({ op }));
        return res ? reply.code(200).send(payload(res)) : reply;
      }),
    );
  }

  for (const op of ['create', 'mkdir', 'delete', 'rename'] as const) {
    app.post(
      `/api/hosts/:hostId/files/${op}`,
      called<Post>(async (req, reply, caller) => {
        const { path, to } = req.body ?? {};
        const res = await roundTrip(req, reply, caller, () => {
          if (typeof path !== 'string' || path === '') return 'path is required';
          if (op !== 'rename') return { op, path };
          return typeof to === 'string' && to !== '' ? { op, path, to } : 'to is required';
        });
        return res ? reply.code(200).send(payload(res)) : reply;
      }),
    );
  }

  app.put(
    '/api/hosts/:hostId/files/content',
    { bodyLimit: HOST_FILES_BODY_LIMIT },
    called<{
      Params: { hostId: string };
      Body: { path?: unknown; content?: unknown; baseVersion?: unknown };
    }>(async (req, reply, caller) => {
      const body = req.body ?? {};
      const res = await roundTrip(req, reply, caller, () =>
        typeof body.path === 'string' &&
        body.path !== '' &&
        typeof body.content === 'string' &&
        typeof body.baseVersion === 'string' &&
        body.baseVersion !== ''
          ? { op: 'write', path: body.path, content: body.content, baseVersion: body.baseVersion }
          : 'body must carry path, content and baseVersion',
      );
      return res ? reply.code(200).send(payload(res)) : reply;
    }),
  );

  app.get(
    '/api/hosts/:hostId/log',
    called<{ Params: { hostId: string }; Querystring: { lines?: string } }>(
      async (req, reply, caller) => {
        const lines =
          req.query?.lines === undefined ? HOST_LOG_DEFAULT_LINES : Number(req.query.lines);
        if (!Number.isInteger(lines) || lines < 1) {
          return reply
            .code(400)
            .send({ error: 'invalid_input', message: 'lines must be a positive integer' });
        }
        const out = await readHostLog(
          {
            registry: deps.registry,
            hostLink: deps.hostLink,
            hostFiles: { request },
            refuseAway: deps.refuseAway,
          },
          req.params.hostId,
          lines,
          senderOf(caller),
        );
        if (out.ok) return reply.code(200).send(out.result);
        const status =
          out.error.code === 'host_not_registered'
            ? UNKNOWN_HOST_STATUS
            : out.error.code === 'daemon_unavailable'
              ? 503
              : 502;
        return reply.code(status).send({ error: out.error.code, message: out.error.message });
      },
    ),
  );

  return { request };
}
