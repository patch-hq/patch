// Folder-registry REST endpoint (spec/04 § Folders).
//
// `GET /api/folders` serves the host-owned folder list for cold-start: a
// surface that connects after the host published its `folders.list` snapshot
// reads the current list here rather than waiting for the next push. Mirrors
// how `GET /api/chats` exposes the ChatState. Live updates still
// arrive over the WS (`folders.list` / `folders.updated` fan-out).
//
// Open to a person and to any host of the account, for any host (spec/10 § Callers);
// browsing and creating are an agent's only once `agentsControlChats` is on.
// NO FALLBACK — missing/invalid/revoked → 401.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import type { WireEvent } from '@patch/wire';
import type { Registry } from './registry.js';
import type { FolderRegistry } from './folder-registry.js';
import type { HostLink } from './host-link.js';
import { checkRegisteredHost, UNKNOWN_HOST_STATUS } from './host-addressing.js';
import { called } from './http/authed.js';
import { mayReachAccount } from './chat-routes/shared.js';
import type { ReachGate } from './reach-gate.js';
import { senderOf } from './caller/caller.js';

export interface FolderRoutesDeps {
  logger: Logger;
  registry: Registry;
  folderRegistry: FolderRegistry;
  hostLink: HostLink;
  idGenerator: () => string;
  /** Whether an agent may browse or make folders. */
  gate: Pick<ReachGate, 'switchOn'>;
}

/** How long GET /api/folders/browse blocks waiting for the host RPC. */
const BROWSE_REQUEST_TIMEOUT_MS = 5_000;

export function registerFolderRoutes(app: FastifyInstance, deps: FolderRoutesDeps): void {
  // ---- GET /api/folders ----
  // The flat published registry — the one-tap shortcut for the common case.
  app.get(
    '/api/folders',
    called(async (req, reply) => {
      // Grouped by host, because the picker renders one group per host
      // (spec/04 § Folders). A flat union would make two hosts' identical paths
      // indistinguishable.
      return reply.code(200).send({ hosts: deps.folderRegistry.list() });
    }),
  );

  // ---- GET /api/folders/browse?dir=<abs> ----
  // spec/04 § Browsing (directory listing) — the folder BROWSER. Round-trips
  // `patch.folders.browse.request` over the host-link (the host owns the
  // project filesystem) and returns its child-directory listing. With no `dir`
  // the host returns its browsable roots. NO FALLBACK: a dir escaping the
  // project roots → 404 folder_not_found; timeout → 504.
  const browsePending = new Map<
    string,
    {
      resolve: (ev: Extract<WireEvent, { type: 'patch.folders.browse.response' }>) => void;
      timeout: NodeJS.Timeout;
    }
  >();
  deps.hostLink.onEvent((event: WireEvent) => {
    if (event.type !== 'patch.folders.browse.response') return;
    const w = browsePending.get(event.requestId);
    if (!w) return;
    browsePending.delete(event.requestId);
    clearTimeout(w.timeout);
    w.resolve(event);
  });
  const handleBrowse = (create: boolean) =>
    called(
      async (
        req: FastifyRequest<{ Querystring: { dir?: string; hostId?: string } }>,
        reply: FastifyReply,
        caller,
      ) => {
        if (!mayReachAccount(deps.gate, req, reply, caller)) return reply;
        // Browsing is addressed to ONE host — the surface must say which, because
        // it is never the surface's own filesystem being browsed (spec/04 §
        // Browsing).
        const hostId = (req.query?.hostId ?? '').toString().trim();
        if (!hostId) {
          return reply.code(400).send({ error: 'invalid query', message: 'hostId is required' });
        }
        // …and it must be a host this account registered. Browsing an unknown
        // host's filesystem must not fall through to whichever host is
        // attached — that would list the wrong host's directories.
        const unknownHost = checkRegisteredHost(deps.registry, hostId);
        if (unknownHost) {
          deps.logger.warn({ hostId }, 'GET /api/folders/browse rejected: unregistered hostId');
          return reply.code(UNKNOWN_HOST_STATUS).send(unknownHost);
        }
        const dir = (req.query?.dir ?? '').toString().trim();
        if (create && !dir) {
          return reply.code(400).send({ error: 'invalid query', message: 'dir is required' });
        }
        const requestId = deps.idGenerator();
        const result = await new Promise<
          Extract<WireEvent, { type: 'patch.folders.browse.response' }> | 'timeout'
        >((resolveP) => {
          const timeout = setTimeout(() => {
            browsePending.delete(requestId);
            resolveP('timeout');
          }, BROWSE_REQUEST_TIMEOUT_MS);
          browsePending.set(requestId, { resolve: resolveP, timeout });
          deps.hostLink.send(senderOf(caller), {
            type: 'patch.folders.browse.request',
            requestId,
            hostId,
            // Empty dir → omit so the host returns its browsable roots.
            ...(dir ? { dir } : {}),
            ...(create ? { create: true } : {}),
          });
        });
        if (result === 'timeout') {
          return reply.code(504).send({ error: 'daemon_timeout' });
        }
        if (!result.ok) {
          const code = result.error?.code ?? 'internal';
          const status =
            code === 'folder_not_found'
              ? 404
              : code === 'still_opening'
                ? 409
                : code === 'permission_denied'
                  ? 403
                  : 502;
          return reply
            .code(status)
            .send({ error: code, message: result.error?.message ?? 'browse error' });
        }
        return reply.code(200).send({
          hostId: result.hostId,
          dir: result.dir ?? null,
          parent: result.parent ?? null,
          entries: result.entries ?? [],
        });
      },
    );
  app.get<{ Querystring: { dir?: string; hostId?: string } }>(
    '/api/folders/browse',
    handleBrowse(false),
  );
  // ---- POST /api/folders/create?hostId=&dir=<abs> ----
  // Make the folder (and any missing parents) on the host, then return its
  // listing — the new-chat picker's "Create folder".
  app.post<{ Querystring: { dir?: string; hostId?: string } }>(
    '/api/folders/create',
    handleBrowse(true),
  );
}
