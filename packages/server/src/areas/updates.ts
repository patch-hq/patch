import type { FastifyInstance } from 'fastify';
import { authed } from '../http/authed.js';
import { readChannel, writeChannel } from '../release-channel.js';
import { readAvailableRelease } from '../release-mirror.js';
import { compareVersions } from '@patch/auth';
import { type AuthOkHost, MIN_SURFACE_PROTOCOL, WIRE_PROTOCOL_VERSION } from '@patch/wire';
import { GIT_SHA, SERVER_SHA, VERSION } from '../version.js';
import { describeWebBundle, type WebBundleManifest } from '../web-bundle.js';
import { buildVersionReport, readPublishedArtifact, readWebLayer } from '../version-report.js';
import type { WsHub } from '../ws-hub.js';
import type { CoreArea } from './core.js';
import type { DownloadsArea } from './downloads.js';
import type { WebArea } from './web.js';

const UPDATE_ALL_CHECK_MS = 30_000;
const UPDATE_ALL_SURFACE_ID = 'update-all';

/** What every layer of Patch is running and where they disagree, and the controls that move them all to the newest release. */
/** Whether `candidate` is a newer release than `running`; unparseable is never newer. */
const newer = (candidate: string, running: string): boolean =>
  (compareVersions(candidate, running) ?? 0) > 0;

export function buildUpdatesArea(
  app: FastifyInstance,
  core: CoreArea,
  deps: { hub: WsHub; downloads: DownloadsArea; web: WebArea },
): void {
  const { log, registry, serverDir, presence, hostLink } = core;
  const { hub, downloads, web } = deps;
  const { updateControl } = downloads;
  // Compared against the SPA's deployedAt to expose a server that was redeployed while the UI was left behind.
  const serverStartedAt = new Date().toISOString();

  // The web UI as one complete set the desktop app downloads and carries
  // (spec/11 § Desktop web bundle). Unauthenticated like the update feed: the app
  // asks before it holds any credential, and the files are the public /app.
  // Described once per deployed build; a deploy changes index.html's mtime.
  let described: { key: string; manifest: Promise<WebBundleManifest | null> } | null = null;
  app.get('/api/web-bundle', { logLevel: 'warn' }, async (_req, reply) => {
    const layer = web.root === null ? null : readWebLayer(web.root);
    if (web.root === null || layer === null) {
      return reply.code(404).send({ error: 'this server serves no web UI' });
    }
    const key = `${layer.bundle}:${layer.deployedAt}`;
    if (described?.key !== key) {
      described = {
        key,
        manifest: describeWebBundle(web.root, {
          protocol: WIRE_PROTOCOL_VERSION,
          minSurfaceProtocol: MIN_SURFACE_PROTOCOL,
        }),
      };
    }
    const manifest = await described.manifest;
    if (manifest === null) {
      return reply.code(404).send({ error: 'the served web UI carries no version stamp' });
    }
    return reply
      .header('cache-control', 'no-store')
      .send({ ...manifest, autoUpdate: updateControl.isAutoUpdate() });
  });

  const hostsBehind = (): AuthOkHost[] =>
    hub.hosts().filter((h) => h.online && h.host && newer(VERSION, h.host.hostVersion));
  /** Hosts wait while a newer release is still to reach the server: a host told to update would go past it. */
  const serverFirst = (): boolean => {
    const available = readAvailableRelease(downloads.dir)?.version ?? null;
    return available !== null && newer(available, VERSION);
  };
  const tellToUpdate = (hosts: AuthOkHost[]): void => {
    for (const { hostId } of hosts) {
      hostLink.sendTo(hostId, UPDATE_ALL_SURFACE_ID, { type: 'host.update', hostId });
    }
  };

  // The server, then every host, move to the newest release whatever the
  // auto-update switch says. The hold returns once each is on it or has said it cannot be.
  app.post(
    '/api/update-all',
    authed(registry, async (_req, reply) => {
      log.info({ running: VERSION }, 'update everything requested');
      updateControl.requestUpdateAll();
      // Asking again is also what retries a host whose update failed.
      if (!serverFirst()) tellToUpdate(hostsBehind());
      return reply.code(202).send({ ok: true });
    }),
  );
  const updateAllDone = setInterval(() => {
    if (!updateControl.updateAllPending() || serverFirst()) return;
    const waiting = hostsBehind().filter((h) => h.host?.updateRefused === undefined);
    if (waiting.length > 0) {
      tellToUpdate(waiting);
      return;
    }
    log.info(
      { version: VERSION, failed: hostsBehind().map((h) => h.hostId) },
      'update everything finished',
    );
    updateControl.clearUpdateAll();
  }, UPDATE_ALL_CHECK_MS);
  updateAllDone.unref();
  app.addHook('onClose', async () => clearInterval(updateAllDone));

  // Stable (default) or dev, which includes prereleases. `off` stays an
  // operator choice (`patch-server channel off`): this route moves only between
  // the two a user may pick, and refuses to touch off.
  app.put(
    '/api/release-channel',
    authed(registry, async (req, reply) => {
      const wanted = (req.body as { channel?: unknown } | null)?.channel;
      if (wanted !== 'stable' && wanted !== 'dev') {
        return reply.code(400).send({ error: 'channel must be "stable" or "dev"' });
      }
      if (readChannel(serverDir) === 'off') {
        return reply.code(409).send({
          error: 'this server has updates turned off by its operator (patch-server channel)',
        });
      }
      writeChannel(serverDir, wanted);
      log.info({ channel: wanted }, 'release channel changed');
      return reply.send({ channel: wanted });
    }),
  );

  // Authenticated because it enumerates the account's linked devices and the
  // builds they are on; `/api/healthz` stays the public probe. It re-reads the
  // mounted web dist and the downloads dir on every request, so "Check now"
  // reflects the box as it is.
  app.get(
    '/api/version',
    authed(registry, async (_req, reply) => {
      const hostBuild = hub.getHostBuild();
      const failed = updateControl.failedRelease();
      return reply.code(200).send(
        buildVersionReport({
          now: new Date(),
          server: {
            version: VERSION,
            gitSha: GIT_SHA,
            // Stamped by the Docker build; when it is not (dev), null rather than an invented instant.
            builtAt: process.env['PATCH_BUILT_AT'] ?? null,
            startedAt: serverStartedAt,
            serverSha: SERVER_SHA,
          },
          web: web.root ? readWebLayer(web.root) : null,
          daemon: hostBuild
            ? {
                version: hostBuild.version,
                gitSha: hostBuild.gitSha ?? null,
                builtAt: hostBuild.builtAt ?? null,
                online: hostLink.status() === 'online',
              }
            : null,
          // Per host, so drift between hosts is visible instead of collapsing into one number.
          hosts: hub.hosts().map((h) => ({
            hostId: h.hostId,
            hostName: h.host?.hostName ?? null,
            online: h.online,
            version: h.host?.hostVersion ?? null,
            gitSha: h.host?.gitSha ?? null,
            builtAt: h.host?.builtAt ?? null,
            ...(h.host?.compat ? { compat: h.host.compat } : {}),
          })),
          release: {
            available: readAvailableRelease(downloads.dir)?.version ?? null,
            channel: readChannel(serverDir),
            autoUpdate: updateControl.isAutoUpdate(),
            updating: updateControl.updateAllPending(),
            ...(failed ? { failed } : {}),
          },
          desktop: readPublishedArtifact(
            downloads.dir,
            'desktop-latest.json',
            (file) => `/api/desktop/${file}`,
          ),
          android: readPublishedArtifact(
            downloads.dir,
            'android-latest.json',
            (file) => `/api/download/${file}`,
          ),
          clients: presence.snapshot().map((p) => ({
            surfaceId: p.surfaceId,
            surfaceKind: p.surfaceKind,
            online: p.online,
            lastSeenAt: new Date(p.lastHeartbeat).toISOString(),
            version: p.build?.version ?? 'unknown',
            gitSha: p.build?.gitSha ?? null,
            builtAt: p.build?.builtAt ?? null,
          })),
        }),
      );
    }),
  );
}
