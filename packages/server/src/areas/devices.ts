import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Timer } from '@patch/wire';
import type { BuildOptions } from '../app.js';
import { AudioSessionRouter } from '../audio-relay.js';
import { registerCardRoutes } from '../card-routes.js';
import { type DeviceControlHandle, registerDeviceControlRoute } from '../device-control.js';
import { ScreenService } from '../screens.js';
import { accountZone } from '../settings.js';
import type { SharedSettingsService } from '../shared-settings.js';
import { SpeechEngineStore } from '../speech-engines.js';
import { registerTimerRoutes } from '../timer-routes.js';
import { TimerService } from '../timers.js';
import { registerTvRoutes } from '../tv-routes.js';
import { TvService } from '../tv.js';
import type { CoreArea } from './core.js';

/** How long text for a device announcement waits for the device to join its session. */
const PENDING_SPEECH_TTL_MS = 5 * 60_000;

/** What a server with no voice-device secret answers: no device is ever connected. */
const NO_DEVICES: DeviceControlHandle = {
  list: () => [],
  announce: () => 0,
  syncTimers: () => undefined,
  syncScreen: () => undefined,
  syncScreens: () => undefined,
  sendTo: () => false,
  disconnect: () => undefined,
  checkFirmware: async () => 0,
};

export interface DevicesArea {
  /** Voice devices, screens and TVs connected to this server. */
  control: DeviceControlHandle;
  timers: TimerService;
  screens: ScreenService;
  tv: TvService;
  /** Each device's last speech-engine report, for direct calls. */
  speechEngines: SpeechEngineStore;
  /** Which host serves each live audio session. */
  audioSessions: AudioSessionRouter;
  /** The announcement text queued for a device's session, handed over once. */
  takeSpeech(sessionId: string): string | undefined;
}

/**
 * The things a voice device, screen or TV is told: timers and alarms, what each
 * screen shows, the TV's bedtime and PIN, and the control socket they connect to.
 * The server holds the state, so a timer outlives the voice session that set it.
 */
export function buildDevicesArea(
  app: FastifyInstance,
  opts: BuildOptions,
  core: CoreArea,
  settings: SharedSettingsService,
): DevicesArea {
  const { log, registry, accountDir, now, push, connections, chatRegistry, hostLink } = core;

  const speechEngines = new SpeechEngineStore({
    dataDir: accountDir,
    logger: log.child({ component: 'speech-engines' }),
    nowMs: now,
  });
  const audioSessions = new AudioSessionRouter();
  app.addHook('onClose', async () => audioSessions.clear());
  const pendingSpeech = new Map<string, string>();

  // The services below tell the devices when they change, and the devices read
  // the services when they connect: each side holds the other, so the control
  // socket is declared after them and their callbacks (only ever run later,
  // from a timer or a request) reach it.
  const isOnline = (id: string): boolean => control.list().some((d) => d.deviceId === id);
  const tvs = (): { id: string; label: string }[] =>
    registry
      .listSurfaces()
      .filter((s) => s.surfaceKind === 'tv' && !registry.isRevoked(s.surfaceId))
      .map((s) => ({ id: s.surfaceId, label: s.label }));
  const timeZone = (): string => accountZone(settings.current());

  const ringPhones = async (t: Timer): Promise<void> => {
    const account = registry.getAccount();
    if (!account) return;
    const tokens = [
      ...new Set(registry.listPushTokenRecords(account.accountId).map((r) => r.token)),
    ];
    if (tokens.length === 0) return;
    try {
      await push.send(tokens, {
        title: t.kind === 'alarm' ? 'Alarm' : 'Timer',
        body: t.label !== '' ? `${t.label} is done` : 'Time is up',
        data: { kind: 'timer', timerId: t.id },
        urgent: true,
        urgentSound: true,
      });
    } catch (err) {
      log.error({ err, timerId: t.id }, 'timers: could not push the ring to the phones');
    }
  };
  const timers = new TimerService({
    logger: log.child({ component: 'timers' }),
    timeZone,
    file: join(accountDir, 'timers.json'),
    now,
    onChanged: (all) => {
      control.syncTimers(all);
      void connections.sendToAll({ type: 'timers.changed', timers: all });
    },
    // A phone that is put away holds no live connection: wake it.
    onRing: (t) => void ringPhones(t),
  });
  registerTimerRoutes(app, { registry, timers });

  const screens = new ScreenService({
    logger: log.child({ component: 'screens' }),
    timeZone,
    file: join(accountDir, 'screens.json'),
    screens: () =>
      registry
        .listSurfaces()
        .filter(
          (s) =>
            (s.surfaceKind === 'screen' || s.surfaceKind === 'tv') &&
            !registry.isRevoked(s.surfaceId),
        )
        .map((s) => ({ id: s.surfaceId, label: s.label })),
    isOnline,
    onChanged: (id) => control.syncScreen(id),
    onCardsChanged: () => {
      control.syncScreens();
      void connections.sendToAll({ type: 'cards.changed', cards: screens.allCards() });
    },
    now,
  });
  registerCardRoutes(app, { registry, screens });

  const tv = new TvService({
    logger: log.child({ component: 'tv' }),
    timeZone,
    quietHoursEnd: () => settings.current().quietHoursEnd,
    file: join(accountDir, 'tv.json'),
    tvs,
    isOnline,
    send: (id, frame) => control.sendTo(id, frame),
    screens,
    now,
  });
  registerTvRoutes(app, { registry, tv, tvs, isOnline });
  app.addHook('onClose', async () => {
    timers.close();
    screens.close();
  });

  const control: DeviceControlHandle =
    opts.internalToken && opts.internalToken.length >= 16
      ? registerDeviceControlRoute(app, {
          logger: log.child({ component: 'device-control' }),
          timers,
          screens,
          tv,
          queueSpeech: (sessionId, text) => {
            pendingSpeech.set(sessionId, text);
            // A device that never joins must not leave its text behind.
            setTimeout(() => pendingSpeech.delete(sessionId), PENDING_SPEECH_TTL_MS).unref();
          },
          registry,
          chatRegistry,
          internalToken: opts.internalToken,
          isHostOnline: (hostId) => hostLink.isOnline(hostId),
          recordSessionHost: (sessionId, hostId) => audioSessions.record(sessionId, hostId),
          nowMs: now,
        })
      : NO_DEVICES;

  return {
    control,
    timers,
    screens,
    tv,
    speechEngines,
    audioSessions,
    takeSpeech: (sessionId) => {
      const text = pendingSpeech.get(sessionId);
      pendingSpeech.delete(sessionId);
      return text;
    },
  };
}
