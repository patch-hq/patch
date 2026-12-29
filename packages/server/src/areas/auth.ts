import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { AUTH_CLOSE_REASONS, DEFAULT_RELAY_URL, SPECIAL_THREAD_IDS } from '@patch/wire';
import type { BuildOptions } from '../app.js';
import type { ChatMove } from '../chat-rehome.js';
import { removalRefusal } from '../host-addressing.js';
import { registerAuthRoutes, type AuthRoutesHandle } from '../auth-routes.js';
import type { HooksInterface } from '../hooks/types.js';
import { authed } from '../http/authed.js';
import { leftByRecovery } from '../left-by-recovery.js';
import { configuredPublicUrl } from '../public-url.js';
import { signedTag } from '../release-channel.js';
import { readServedRelease, releaseCheckProblem } from '../release-mirror.js';
import { DirectSlotClaimer } from '../relay-service.js';
import type { Allowances } from '../permissions/allowances.js';
import type { SharedSettingsService } from '../shared-settings/index.js';
import type { CoreArea } from './core.js';
import type { DevicesArea } from './devices.js';
import type { HostsArea } from './hosts.js';
import type { openJobStore } from './jobs.js';
import type { NotificationsArea } from './notifications.js';
import type { VoiceArea } from './voice.js';

/** Who may connect: pairing and sign-in, the surfaces and presence the account has, and what the relay says about remote access. */
export function buildAuthArea(
  app: FastifyInstance,
  opts: BuildOptions,
  core: CoreArea,
  deps: {
    removeHost: HostsArea['removeHost'];
    settings: SharedSettingsService;
    devices: DevicesArea;
    voice: VoiceArea;
    notifications: NotificationsArea;
    jobs: ReturnType<typeof openJobStore>;
    hooks: HooksInterface;
    allowances: Allowances;
    downloadsDir: string;
    rehome: (move: ChatMove) => Promise<void>;
  },
): AuthRoutesHandle {
  const { log, registry, now, presence, connections, networks, hostLink } = core;
  const { settings, devices, voice, notifications, downloadsDir } = deps;
  const online = (id: string): boolean => devices.control.list().some((d) => d.deviceId === id);

  // Every connection of its is asked for the key it has just shown: a copy of its credential has none.
  registry.onHeldToKey = (surfaceId) => {
    connections.disconnectSurface(surfaceId);
    devices.control.disconnect(surfaceId, AUTH_CLOSE_REASONS.error);
  };

  const routes = registerAuthRoutes(app, {
    logger: log.child({ component: 'auth-routes' }),
    networks,
    registry,
    isDeviceOnline: online,
    deviceFirmware: (id) => devices.control.list().find((d) => d.deviceId === id)?.fwVersion,
    removalRefusal: (hostId) => removalRefusal(core, hostId),
    // The account's first host starts the Manager: the one with no row to leave and nothing to carry.
    hostRegistered: async (hostId) => {
      if (registry.registeredHostIds().length > 1) return;
      if (await core.chatState.open(SPECIAL_THREAD_IDS.manager)) return;
      await deps.rehome({ chatId: SPECIAL_THREAD_IDS.manager, toHostId: hostId });
    },
    presence,
    speechEngines: devices.speechEngines,
    ...(opts.relay ? { relay: opts.relay } : {}),
    ...(opts.relay
      ? {}
      : {
          directSlots:
            opts.directSlots ??
            new DirectSlotClaimer(
              core.secrets,
              process.env['PATCH_RELAY_URL'] ?? DEFAULT_RELAY_URL,
              configuredPublicUrl,
            ),
        }),
    joinHost: {
      publicUrl: configuredPublicUrl,
      // The manifest the artifacts are served from, so a command can never name a build that is not published.
      hostVersion: () => {
        const path = join(downloadsDir, 'host-latest.json');
        if (!existsSync(path)) return null;
        const v = (JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown }).version;
        return typeof v === 'string' && v.length > 0 ? v : null;
      },
      // Both facts are read from the signed manifest, not from what GitHub calls the release.
      installer: async () => {
        const release = await readServedRelease(downloadsDir);
        const sha256 = release?.files['install-host.sh']?.sha256;
        return release && sha256 ? { tag: signedTag(release), sha256 } : null;
      },
      releaseProblem: () => releaseCheckProblem(),
    },
    hostLink,
    accountSettings: settings,
    terminateSurface: (surfaceId) => connections.terminateSurface(surfaceId),
    disconnectSurface: (surfaceId) => connections.disconnectSurface(surfaceId),
    endDeviceSessions: (surfaceId) => {
      devices.control.disconnect(surfaceId);
      voice.audioCalls.end(surfaceId);
    },
    broadcast: (event) => connections.sendToAll(event),
    pushSignInRequest: ({ title }) =>
      notifications.router.route({
        type: 'notify',
        chatId: 'signin-request',
        kind: 'signin-request',
        channel: 'push',
        message: `${title} Open Patch to answer.`,
        priority: 'urgent',
      }),
    removeHost: deps.removeHost,
    endMove: () => opts.moves?.endForRecovery(),
    leftByRecovery: () => leftByRecovery(deps),
    ...(opts.administrator ? { administrator: opts.administrator } : {}),
    nowMs: now,
    ...(opts.pairingNonceStore ? { nonceStore: opts.pairingNonceStore } : {}),
  });

  // What Settings shows under remote access: whether devices can reach this
  // server through the relay right now, and what a new one would be told.
  app.get(
    '/api/relay',
    authed(registry, async (_req, reply) => {
      if (!opts.relay) return reply.code(200).send({ enabled: false });
      return reply.code(200).send({ enabled: true, ...opts.relay.info(), ...opts.relay.status() });
    }),
  );
  return routes;
}
