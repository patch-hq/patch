import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Timer } from '@patch/wire';
import type { DeviceControlOutbound } from '@patch/wire/device-control';
import type { BuildOptions } from '../app.js';
import { AudioSessionRouter } from '../audio-relay.js';
import { registerCardRoutes } from '../card-routes.js';
import {
  createDeviceAsks,
  type DeviceControlHandle,
  registerDeviceControlRoute,
} from '../device-control.js';
import { ScreenService } from '../screens.js';
import { accountZone } from '../settings.js';
import type { SharedSettingsService } from '../shared-settings/index.js';
import { SpeechEngineStore } from '../speech-engines.js';
import { registerTimerRoutes } from '../timer-routes.js';
import { TimerService } from '../timers.js';
import { registerTvRoutes } from '../tv-routes.js';
import { TvService } from '../tv.js';
import type { CoreArea } from './core.js';
import type { PushPayload } from '../notifications/policy.js';
import {
  RingingTimers,
  nativeTimerRingPayload,
  timerEndedPayload,
  timerRingPayload,
} from '../notifications/timer-push.js';

/** How long text for a device announcement waits for the device to join its session. */
const PENDING_SPEECH_TTL_MS = 5 * 60_000;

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
  const { log, registry, accountDir, now, mintVoice, push, connections, chatState, hostLink } =
    core;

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
      .filter((s) => s.surfaceKind === 'tv' && !registry.isSurfaceRevoked(s.surfaceId))
      .map((s) => ({ id: s.surfaceId, label: s.label }));
  const timeZone = (): string => accountZone(settings.current());

  // A phone that is put away holds no live connection, so a timer going off
  // wakes it by push, and a phone that rings it natively is told when it stops
  // (notifications/timer-push.ts).
  const phones = () => {
    const account = registry.getAccount();
    return account ? registry.listPushTokenRecords(account.accountId) : [];
  };
  const pushTimer = async (
    tokens: string[],
    payload: PushPayload,
    timerId: string,
    what: string,
  ): Promise<void> => {
    if (tokens.length === 0) return;
    try {
      await push.send([...new Set(tokens)], payload);
    } catch (err) {
      log.error({ err, timerId }, `timers: could not push the ${what} to the phones`);
    }
  };
  const ringPhones = async (t: Timer): Promise<void> => {
    const all = phones();
    await Promise.all([
      pushTimer(
        all.filter((p) => p.ringsTimers === true).map((p) => p.token),
        nativeTimerRingPayload(t),
        t.id,
        'ring',
      ),
      pushTimer(
        all.filter((p) => p.ringsTimers !== true).map((p) => p.token),
        timerRingPayload(t),
        t.id,
        'ring',
      ),
    ]);
  };
  const ringing = new RingingTimers();
  const endPhoneRings = (all: readonly Timer[]): void => {
    for (const id of ringing.update(all)) {
      void pushTimer(
        phones()
          .filter((p) => p.ringsTimers === true)
          .map((p) => p.token),
        timerEndedPayload(id),
        id,
        'end of the ring',
      );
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
      endPhoneRings(all);
    },
    onRing: (t) => void ringPhones(t),
  });
  registerTimerRoutes(app, { timers });

  const screens = new ScreenService({
    logger: log.child({ component: 'screens' }),
    timeZone,
    file: join(accountDir, 'screens.json'),
    statesFile: join(accountDir, 'screen-states.json'),
    screens: () =>
      registry
        .listSurfaces()
        .filter(
          (s) =>
            (s.surfaceKind === 'screen' || s.surfaceKind === 'tv') &&
            !registry.isSurfaceRevoked(s.surfaceId),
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

  const deviceAsks = createDeviceAsks({
    send: (id, frame) => control.sendTo(id, frame as DeviceControlOutbound),
    idGenerator: () => randomBytes(6).toString('hex'),
    logger: log.child({ component: 'device-asks' }),
  });
  const tv = new TvService({
    logger: log.child({ component: 'tv' }),
    asks: deviceAsks.asks,
    timeZone,
    file: join(accountDir, 'tv.json'),
    tvs,
    send: (id, frame) => control.sendTo(id, frame),
    screens,
    now,
  });
  registerTvRoutes(app, { registry, tv, tvs, isOnline });
  app.addHook('onClose', async () => {
    timers.close();
    screens.close();
  });

  const control: DeviceControlHandle = registerDeviceControlRoute(app, {
    logger: log.child({ component: 'device-control' }),
    asks: deviceAsks,
    timers,
    screens,
    tv,
    queueSpeech: (sessionId, text) => {
      pendingSpeech.set(sessionId, text);
      // A device that never joins must not leave its text behind.
      setTimeout(() => pendingSpeech.delete(sessionId), PENDING_SPEECH_TTL_MS).unref();
    },
    registry,
    chatState,
    mintVoice,
    isHostOnline: (hostId) => hostLink.isOnline(hostId),
    recordSession: audioSessions.record,
    nowMs: now,
  });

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
