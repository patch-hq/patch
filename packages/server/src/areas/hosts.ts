import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { BuildOptions } from '../app.js';
import { authed, authedOrHost } from '../http/authed.js';
import { FolderRegistry } from '../folder-registry.js';
import { registerFolderRoutes } from '../folder-routes.js';
import { registerHostControlRoutes } from '../host-control-routes.js';
import { registerHostFilesRoutes } from '../host-files-routes.js';
import { registerHostReplaceRoutes } from '../host-replace-routes.js';
import type { JobsInterface } from '../jobs/types.js';
import { registerMcpAppRoutes } from '../mcp-app-routes.js';
import { ManagerHomeError } from '../manager-home.js';
import { configuredPublicUrl } from '../public-url.js';
import { UNREPORTED_HOST_TTL_MS } from '../registry.js';
import { SecretsRegistry } from '../secrets-registry.js';
import { registerSecretsRoutes } from '../secrets-routes.js';
import type { ServerQueue } from '../server-queue.js';
import type { WsHub } from '../ws-hub.js';
import type { CoreArea } from './core.js';

const UNREPORTED_SWEEP_MS = 10 * 60_000;

export interface HostsArea {
  folderRegistry: FolderRegistry;
  /** Reads files on a host, for checks the server makes on a host's behalf. */
  hostFiles: ReturnType<typeof registerHostFilesRoutes>;
}

/**
 * The hosts registered to the account and what the server relays to them or
 * mirrors from them: the roster and its removal, rename, update and replacement,
 * liveness, the install command, and their folders, files, secrets and MCP apps.
 */
export function buildHostsArea(
  app: FastifyInstance,
  opts: BuildOptions,
  core: CoreArea,
  deps: { hub: WsHub; serverQueue: ServerQueue; jobs: JobsInterface; downloadsDir: string },
): HostsArea {
  const { log, registry, idGenerator, connections, chatRegistry, chatLogStore, hostLink } = core;
  const { hub, serverQueue, jobs, downloadsDir } = deps;

  // A host whose record was made but which never reported in is not a host.
  const expireUnreported = (): void => {
    const gone = registry.expireUnreportedHosts(Date.now(), UNREPORTED_HOST_TTL_MS);
    if (gone.length > 0) log.warn({ hostIds: gone }, 'removed hosts that never reported in');
  };
  expireUnreported();
  const unreportedSweep = setInterval(expireUnreported, UNREPORTED_SWEEP_MS);
  unreportedSweep.unref();
  app.addHook('onClose', async () => clearInterval(unreportedSweep));

  const unknownHost = (reply: FastifyReply, hostId: string): FastifyReply =>
    reply.code(404).send({
      error: 'unknown_host',
      message: `no host registered with hostId: ${hostId}`,
      hostId,
      knownHosts: registry.registeredHostIds(),
    });
  const hostIdRequired = (reply: FastifyReply): FastifyReply =>
    reply.code(400).send({ error: 'hostId_required', message: 'name the host this applies to' });

  // The host connects INTO the server's /ws, so the server cannot dial it:
  // liveness is read from the host's connection state. Authenticated, unlike
  // /api/healthz, because the host-link status is account-internal.
  for (const path of ['/api/daemon/healthz', '/api/host/healthz'])
    app.get(
      path,
      { logLevel: 'warn' },
      authed(registry, async (_req, reply) =>
        hostLink.status() === 'online'
          ? reply.code(200).send({ ok: true })
          : reply.code(503).send({ ok: false, reason: 'host offline' }),
      ),
    );

  // The one-line install command for a target OS. The server is its single
  // source: a surface renders what it is given and never composes the command
  // from its own idea of the server's address or of how a build is named.
  for (const path of ['/api/daemon/install-command', '/api/host/install-command'])
    app.get<{ Querystring: { os?: string } }>(
      path,
      authed<{ Querystring: { os?: string } }>(registry, async (req, reply) => {
        const os = req.query.os;
        if (os !== 'macos' && os !== 'linux') {
          return reply.code(400).send({
            error: 'unknown_os',
            message: `os must be "macos" or "linux" (got: ${os ?? 'none'})`,
          });
        }
        // The manifest the artifacts are served from, so the command can never name a build that isn't published.
        const manifestPath = join(downloadsDir, 'host-latest.json');
        if (!existsSync(manifestPath)) {
          return reply.code(409).send({
            error: 'nothing_published',
            message: 'no host build has been published yet, so there is no install command to give',
          });
        }
        let manifest: { version: string; artifacts: { target: string }[] };
        try {
          manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as typeof manifest;
        } catch {
          return reply.code(409).send({
            error: 'manifest_unreadable',
            message: 'the published manifest could not be read',
          });
        }
        const wanted = os === 'macos' ? 'darwin-' : 'linux-';
        const targets = (manifest.artifacts ?? []).filter((a) => a.target.startsWith(wanted));
        if (targets.length === 0) {
          return reply.code(409).send({
            error: 'no_build_for_os',
            message: `the published build ${manifest.version} has no artifact for ${os}`,
          });
        }
        const publicUrl = configuredPublicUrl().replace(/\/+$/, '');
        if (publicUrl.length === 0) {
          return reply.code(409).send({
            error: 'no_public_url',
            message:
              'this server has no public URL configured, so it cannot state where a new host should fetch from',
          });
        }
        return {
          os,
          version: manifest.version,
          targets: targets.map((t) => t.target),
          command: `curl -fsSL ${publicUrl}/api/daemon/install.sh | sh`,
        };
      }),
    );

  // The same roster the `auth.ok` greeting carries, so REST and the wire can
  // never disagree about which hosts exist. A host reads it too, to answer
  // `patch_list_hosts` for its own chats.
  app.get(
    '/api/hosts',
    authedOrHost(registry, async () => ({
      hosts: hub.hosts().map((h) => ({
        hostId: h.hostId,
        // A host that has never spoken has no self-description; its name is not invented.
        hostName: h.host?.hostName ?? null,
        online: h.online,
        ...(h.host?.defaultModel !== undefined ? { defaultModel: h.host.defaultModel } : {}),
        ...(h.host?.autoJobUsage !== undefined ? { autoJobUsage: h.host.autoJobUsage } : {}),
      })),
    })),
  );

  /** Revoke a host and forget it everywhere (removing it, or replacing it). */
  const removeHostFromAccount = (hostId: string, by: string): void => {
    registry.removeHost(hostId);
    const linkClosed = hub.disconnectHostNow(hostId, () => hostLink.forget(hostId));
    // What the server held for it will never be delivered.
    serverQueue.dropHost(hostId);
    const told = hub.removeHost(hostId);
    log.info(
      { hostId, removedBy: by, linkClosed, surfacesTold: told },
      'host removed from the account',
    );
  };

  // The host's credential is revoked (its next hello is answered `auth.revoked`
  // and it wipes its key), its link closed, and every surface told. The
  // Manager's home is refused with 409 while another host remains: the Manager
  // never moves by itself. Chats that ran on the host stay: their history is the account's.
  app.delete(
    '/api/hosts/:hostId',
    authed<{ Params: { hostId: string } }>(registry, async (req, reply, auth) => {
      const { hostId } = req.params;
      if (!registry.isRegisteredHost(hostId)) return unknownHost(reply, hostId);
      try {
        removeHostFromAccount(hostId, auth.surfaceId);
      } catch (e) {
        if (e instanceof ManagerHomeError && e.code === 'is_home') {
          return reply.code(409).send({ error: 'manager_home', message: e.message, hostId });
        }
        throw e;
      }
      return { ok: true, hosts: hub.hosts() };
    }),
  );

  registerHostControlRoutes(app, {
    logger: log.child({ component: 'host-control-routes' }),
    registry,
    hostLink,
    claudeSettings: (hostId) => hub.claudeSettingsFor(hostId),
    offeredComponents: (hostId) => hub.offeredComponents(hostId),
  });
  registerHostReplaceRoutes(app, {
    logger: log.child({ component: 'host-replace-routes' }),
    registry,
    hostLink,
    chatRegistry,
    chatMoved: (chatId, hostId) => serverQueue.hostFactsChanged(chatId, hostId),
    chatLogStore,
    idGenerator,
    broadcastChatState: (state) => hub.broadcastChatState(state),
    removeHost: removeHostFromAccount,
    hosts: () => hub.hosts(),
    jobs: () => jobs,
    ...(opts.hostReplaceTimeoutMs !== undefined ? { timeoutMs: opts.hostReplaceTimeoutMs } : {}),
  });

  // Relays the `host.update` frame a surface's "Update now" sends; the host installs the newest published build.
  app.post(
    '/api/hosts/update',
    authed<{ Body: { hostId?: string; force?: boolean } | undefined }>(
      registry,
      async (req, reply, auth) => {
        const hostId = req.body?.hostId;
        if (typeof hostId !== 'string' || hostId.length === 0) return hostIdRequired(reply);
        if (!registry.isRegisteredHost(hostId)) return unknownHost(reply, hostId);
        if (!hostLink.isOnline(hostId)) {
          return reply
            .code(503)
            .send({ error: 'host_offline', message: `${hostId} is offline`, hostId });
        }
        const force = req.body?.force === true;
        hostLink.sendTo(hostId, auth.surfaceId, {
          type: 'host.update',
          hostId,
          ...(force ? { force: true } : {}),
        });
        log.info({ hostId, requestedBy: auth.surfaceId, force }, 'host update requested');
        return reply.code(202).send({ ok: true, hostId });
      },
    ),
  );

  // The registry holds a host's name, so a rename is written here and pushed to
  // every surface even when the CLI naming it runs on that very host.
  app.post(
    '/api/hosts/rename',
    authed<{ Body: { hostId?: string; hostName?: string } }>(registry, async (req, reply) => {
      const hostId = req.body?.hostId;
      if (typeof hostId !== 'string' || hostId.length === 0) return hostIdRequired(reply);
      if (!registry.isRegisteredHost(hostId)) return unknownHost(reply, hostId);
      const hostName = req.body?.hostName;
      if (typeof hostName !== 'string' || hostName.trim().length === 0) {
        return reply
          .code(400)
          .send({ error: 'invalid_name', message: 'a host name cannot be empty' });
      }
      registry.setHostName(hostId, hostName.trim());
      // The host keeps its own self-description in step, and persists it across restarts.
      hostLink.sendTo(hostId, 'server', {
        type: 'host.rename',
        hostId,
        hostName: hostName.trim(),
      });
      connections.sendToAll({ type: 'host.rename', hostId, hostName: hostName.trim() });
      return { ok: true, hosts: hub.hosts() };
    }),
  );

  // The host-owned folder list, so `GET /api/folders` can serve a cold-start surface; live updates fan out over the WS.
  const folderRegistry = new FolderRegistry();
  hostLink.onEvent((event) => folderRegistry.observe(event));
  registerFolderRoutes(app, {
    logger: log.child({ component: 'folder-routes' }),
    registry,
    folderRegistry,
    hostLink,
    idGenerator,
  });
  const hostFiles = registerHostFilesRoutes(app, {
    logger: log.child({ component: 'host-files-routes' }),
    registry,
    hostLink,
    idGenerator,
  });
  registerMcpAppRoutes(app, {
    logger: log.child({ component: 'mcp-app-routes' }),
    registry,
    hostLink,
    idGenerator,
  });
  // The server-side mirror of the host-owned secret store.
  const secretsRegistry = new SecretsRegistry();
  hostLink.onEvent((event) => secretsRegistry.observe(event));
  registerSecretsRoutes(app, {
    logger: log.child({ component: 'secrets-routes' }),
    registry,
    secretsRegistry,
    hostLink,
    idGenerator,
  });

  return { folderRegistry, hostFiles };
}
