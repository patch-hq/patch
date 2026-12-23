import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { RELEASE_MANIFEST, RELEASE_SIGNATURE } from '@patch/auth';
import { processLoopLag } from '@patch/wire/loop-lag';
import type { HealthzResponse } from '@patch/wire';
import type { BuildOptions } from '../app.js';
import { multipartByteRanges, parseByteRanges } from '../byte-range.js';
import { MobileUpdateNotifier, registerMobileUpdateRoutes } from '../mobile-updates.js';
import { configuredPublicUrl } from '../public-url.js';
import { RELEASE_REPO } from '../release-channel.js';
import { RELEASE_ON_TRIAL_MESSAGE } from '../release-trial.js';
import type { SharedSettingsService } from '../shared-settings/index.js';
import { UpdateControl } from '../update-control.js';
import { GIT_SHA, VERSION } from '../version.js';
import { desktopBuild, type ReleaseRun, releaseRunFor } from '../version-report.js';
import type { CoreArea } from './core.js';
import type { NotificationsArea } from './notifications.js';

const APK_NAME = /^patch[A-Za-z0-9._-]*\.apk$/;
/** The signed manifest every updater and install script checks a release against, and its signature. */
const SIGNED_RELEASE: Record<string, string> = {
  [RELEASE_MANIFEST]: 'application/json',
  [RELEASE_SIGNATURE]: 'text/plain; charset=utf-8',
};
/** A shell asks every minute while it waits for the desktop build; GitHub is asked at most that often. */
const RELEASE_RUN_TTL_MS = 60_000;

export interface DownloadsArea {
  /** Where the published host artifacts, their manifest and the APKs live. */
  dir: string;
  /** The one switch over server, host and app updates. */
  updateControl: UpdateControl;
  /** The host build currently published, read per call; null when nothing readable is. */
  publishedHost(): { version: string; targets: string[] } | null;
  /** While true no host is offered anything (release-trial.ts). */
  releaseOnTrial(): boolean;
}

/**
 * The published artifacts this server hands out, all unauthenticated because
 * what asks has nothing yet to authenticate with: the Android APKs, the desktop
 * shell's update feed, the host install channel, and the server's own installer.
 * Each `:name` is whitelisted to the shapes the build emits so it cannot leave
 * the directory, and a missing file is a 404, never an empty 200.
 */
export function buildDownloadsArea(
  app: FastifyInstance,
  opts: BuildOptions,
  core: CoreArea,
  settings: SharedSettingsService,
  notifications: NotificationsArea,
): DownloadsArea {
  const { log, serverDir } = core;
  const releaseOnTrial = opts.releaseOnTrial ?? (() => false);
  const dir = process.env.PATCH_DOWNLOADS_DIR ?? '/app/downloads';

  const updateControl = opts.updateControl ?? new UpdateControl({ dataDir: null });
  updateControl.setAutoUpdate(() => settings.current().autoUpdateHosts);

  app.get(
    '/api/healthz',
    // At probe frequency the per-request log line would overwhelm structured-log search.
    { logLevel: 'warn' },
    async (): Promise<HealthzResponse> => ({
      ok: true,
      version: VERSION,
      gitSha: GIT_SHA,
      loopLag: processLoopLag.summary(),
    }),
  );

  // The phone cannot be paired until the app is installed. The versioned
  // filename (patch-<sha>.apk) makes each build a new URL and download name, or
  // the phone's browser would refuse to re-download over the cached `patch.apk`.
  // `patch.apk` and `patch-tv.apk` are aliases for the latest, resolved through
  // their sidecar and never a file on disk (a stray one went stale). The
  // sidecars are public so the delivery step can read back what is published.
  app.get<{ Params: { name: string } }>(
    '/api/download/:name',
    { logLevel: 'warn' },
    async (req, reply) => {
      const name = req.params.name;
      const isApk = APK_NAME.test(name);
      const isSidecar =
        name === 'android-latest.json' ||
        name === 'android-voice-latest.json' ||
        name === 'tv-latest.json';
      if (!isApk && !isSidecar) return reply.code(404).send({ error: 'not found' });
      let fileName = name;
      const aliasSidecar =
        name === 'patch.apk'
          ? 'android-latest.json'
          : name === 'patch-voice.apk'
            ? 'android-voice-latest.json'
            : name === 'patch-tv.apk'
              ? 'tv-latest.json'
              : null;
      if (aliasSidecar !== null) {
        try {
          const sidecar = JSON.parse(readFileSync(join(dir, aliasSidecar), 'utf8')) as {
            file?: unknown;
          };
          if (typeof sidecar.file !== 'string' || !APK_NAME.test(sidecar.file)) {
            throw new Error(`${aliasSidecar} has no valid "file"`);
          }
          fileName = sidecar.file;
        } catch (err) {
          req.log.warn({ err }, `${name} alias: cannot resolve latest release`);
          return reply.code(404).send({ error: 'no such APK published' });
        }
      }
      const artifact = join(dir, fileName);
      if (!existsSync(artifact)) {
        return reply
          .code(404)
          .send({ error: isApk ? 'no such APK published' : 'no APK published' });
      }
      const ok = reply.code(200).header('content-length', String(statSync(artifact).size));
      if (isSidecar) {
        return ok.header('content-type', 'application/json').send(createReadStream(artifact));
      }
      return ok
        .header('content-type', 'application/vnd.android.package-archive')
        .header('content-disposition', `attachment; filename="${fileName}"`)
        .send(createReadStream(artifact));
    },
  );

  registerMobileUpdateRoutes(app, {
    downloadsDir: dir,
    logger: log.child({ component: 'mobile-updates' }),
  });
  const stopAnnouncing = new MobileUpdateNotifier({
    downloadsDir: dir,
    dataDir: serverDir,
    repo: RELEASE_REPO,
    router: notifications.router,
    logger: log.child({ component: 'mobile-updates' }),
  }).start();
  app.addHook('onClose', async () => stopAnnouncing());

  // Whether the Mac app for this server's release is still being built; the
  // desktop shell holds its Restart prompt while it is.
  let runLookup: { at: number; run: Promise<ReleaseRun | null> } | null = null;
  const releaseRun = (): Promise<ReleaseRun | null> => {
    if (!runLookup || Date.now() - runLookup.at > RELEASE_RUN_TTL_MS) {
      runLookup = { at: Date.now(), run: releaseRunFor(RELEASE_REPO, GIT_SHA) };
    }
    return runLookup.run.catch((err: unknown) => {
      runLookup = null;
      throw err;
    });
  };
  app.get('/api/desktop/status', { logLevel: 'warn' }, async () => {
    const build = await desktopBuild(dir, VERSION, releaseRun);
    // `pending` is what shells before the `build` answer read.
    return { build, pending: build === 'pending' };
  });

  // The feed electron-updater's `generic` provider polls: it runs in the
  // Electron main process, before and independently of any surface credential.
  app.get<{ Params: { name: string } }>(
    '/api/desktop/:name',
    { logLevel: 'warn' },
    async (req, reply) => {
      const name = req.params.name;
      const allowed =
        Object.hasOwn(SIGNED_RELEASE, name) ||
        name === 'web-bundle.json' ||
        name === 'latest-mac.yml' ||
        name === 'latest-linux.yml' ||
        name === 'desktop-latest.json' ||
        name === 'desktop-linux-latest.json' ||
        /^Patch-[A-Za-z0-9._-]+\.(zip|dmg|AppImage)(\.blockmap)?$/.test(name);
      if (!allowed) return reply.code(404).send({ error: 'not found' });
      const artifact = join(dir, name);
      if (!existsSync(artifact)) {
        return reply.code(404).send({ error: 'no such desktop artifact published' });
      }
      const contentType = Object.hasOwn(SIGNED_RELEASE, name)
        ? SIGNED_RELEASE[name]!
        : name.endsWith('.yml')
          ? 'text/yaml'
          : name.endsWith('.json')
            ? 'application/json'
            : 'application/octet-stream';
      // A differential update asks for the changed blocks of the zip in ONE
      // multi-range request, which it only accepts as 206 multipart/byteranges.
      const size = statSync(artifact).size;
      const ranges = parseByteRanges(req.headers.range, size);
      reply.header('content-type', contentType).header('accept-ranges', 'bytes');
      if (ranges === 'unsatisfiable') {
        return reply.code(416).header('content-range', `bytes */${size}`).send();
      }
      if (ranges && ranges.length > 1) {
        const multi = multipartByteRanges(artifact, ranges, size, contentType);
        return reply
          .code(206)
          .header('content-type', `multipart/byteranges; boundary=${multi.boundary}`)
          .header('content-length', String(multi.length))
          .send(multi.body);
      }
      if (ranges) {
        const range = ranges[0]!;
        return reply
          .code(206)
          .header('content-range', `bytes ${range.start}-${range.end}/${size}`)
          .header('content-length', String(range.end - range.start + 1))
          .send(createReadStream(artifact, { start: range.start, end: range.end }));
      }
      return reply
        .code(200)
        .header('content-length', String(size))
        .send(createReadStream(artifact));
    },
  );

  // The host install and self-update channel: install route 1 is a shell
  // command pasted into a host with nothing on it, so there is no credential
  // to ask for. The pairing code is what gates joining the account, and that is
  // redeemed later against an authenticated route. `install.sh` is served with
  // this server's public URL substituted in, so the pasted one-liner takes no arguments.
  for (const path of ['/api/daemon/:name', '/api/host/:name'])
    app.get<{ Params: { name: string } }>(path, { logLevel: 'warn' }, async (req, reply) => {
      const { name } = req.params;
      const isScript = name === 'install.sh';
      const manifestType =
        name === 'host-latest.json'
          ? 'application/json'
          : Object.hasOwn(SIGNED_RELEASE, name)
            ? SIGNED_RELEASE[name]
            : undefined;
      const isArtifact = /^patch-(host|voice)-[A-Za-z0-9._-]+\.tar\.gz(\.sig)?$/.test(name);
      if (!isScript && !manifestType && !isArtifact) {
        return reply.code(404).send({ error: 'not found' });
      }
      // Without its signed manifest no host, old or new, can move to a build.
      if (manifestType && releaseOnTrial()) {
        return reply
          .code(503)
          .send({ error: 'release_on_trial', message: RELEASE_ON_TRIAL_MESSAGE });
      }
      const artifact = join(dir, name);
      if (!existsSync(artifact)) {
        return reply.code(404).send({ error: 'no such host artifact published' });
      }
      if (isScript) {
        // Without a public URL the script keeps its placeholder and refuses
        // itself, rather than the server inventing an address.
        const script = readFileSync(artifact, 'utf8').replace(
          /@@PATCH_SERVER_URL@@/g,
          configuredPublicUrl().replace(/\/+$/, ''),
        );
        return reply
          .code(200)
          .header('content-type', 'text/x-shellscript; charset=utf-8')
          .send(script);
      }
      return reply
        .code(200)
        .header('content-type', manifestType ?? 'application/gzip')
        .header('content-length', String(statSync(artifact).size))
        .send(createReadStream(artifact));
    });

  // What `curl <url>/install.sh | sudo sh` fetches: the installer, the release
  // tarball under a stable name, and the signed manifest it is checked against,
  // as the release mirror published them. The checksum is for installers that
  // predate the signed manifest.
  app.get<{ Params: { name: string } }>(
    '/api/server-release/:name',
    { logLevel: 'warn' },
    async (req, reply) => {
      const name = req.params.name;
      const types: Record<string, string> = {
        'install.sh': 'text/x-shellscript; charset=utf-8',
        'patch-server.tar.gz': 'application/gzip',
        'patch-server.tar.gz.sha256': 'text/plain; charset=utf-8',
        ...SIGNED_RELEASE,
      };
      const contentType = Object.hasOwn(types, name) ? types[name] : undefined;
      if (!contentType) return reply.code(404).send({ error: 'not found' });
      // The signed manifest covers the whole release, so it lives beside the other manifests.
      const artifact = Object.hasOwn(SIGNED_RELEASE, name)
        ? join(dir, name)
        : join(dir, 'server-release', name);
      if (!existsSync(artifact)) {
        return reply.code(404).send({ error: 'no such server release published' });
      }
      return reply
        .code(200)
        .header('content-type', contentType)
        .header('content-length', String(statSync(artifact).size))
        .send(createReadStream(artifact));
    },
  );

  return {
    dir,
    updateControl,
    // Read per connect, not cached: a deploy publishes the host and restarts
    // this server in one run, but a hand-published host must count too.
    releaseOnTrial,
    publishedHost: () => {
      if (releaseOnTrial()) return null;
      try {
        const manifest = JSON.parse(readFileSync(join(dir, 'host-latest.json'), 'utf8')) as {
          version?: unknown;
          artifacts?: { target?: unknown }[];
        };
        if (typeof manifest.version !== 'string') return null;
        const targets = (manifest.artifacts ?? [])
          .map((a) => a.target)
          .filter((t): t is string => typeof t === 'string');
        return { version: manifest.version, targets };
      } catch {
        return null;
      }
    },
  };
}
